//go:build windows

package main

// The Server Manager's settings: one section at a time, every value in it on
// screen, saved together.
import (
	"fmt"
	"strings"
	"syscall"
	"unsafe"
)

const (
	idSettingSection = 2001 // one per section
	idSettingSave    = 2020
	idSettingRestart = 2021
	idSettingClose   = 2022
	idSettingChoice  = 2100 // row*10 + choice

	settingsWidth  = 720
	settingsRail   = 150
	settingsMargin = 22
)

type settingRow struct {
	spec    nativeSettingSpec
	edit    uintptr
	choices []uintptr
	value   string // the choice picked, for settings with options
	saved   string
	top     int32
}

type windowsSettingsWindow struct {
	hwnd       uintptr
	controller *windowsServerController
	instance   uintptr
	dpi        int32
	theme      panelTheme
	fonts      panelFonts
	field      uintptr
	buttons    map[uintptr]*panelButton
	hovered    uintptr
	sections   []uintptr
	names      []string
	current    int
	rows       []*settingRow
	save, restart, close uintptr
	note       string
	noteTone   rowTone
	changed    bool // saved something that needs a restart
}

func openWindowsServerSettings(controller *windowsServerController) error {
	instance, _, _ := procGetModuleHandleW.Call(0)
	cursor, _, _ := procLoadCursorW.Call(0, 32512)
	className := utf16("ClusterServerNativeSettings")
	wc := wndClassEx{cbSize: uint32(unsafe.Sizeof(wndClassEx{})), wndProc: settingsCallback, instance: instance, cursor: cursor, className: className, icon: controller.ui.windowIcon, iconSmall: loadClusterServerIcon(16)}
	if atom, _, err := procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc))); atom == 0 {
		if errno, ok := err.(syscall.Errno); !ok || errno != 1410 { return fmt.Errorf("could not register the settings window: %v", err) }
	}
	dpi := controller.ui.dpi
	hwnd, _, err := procCreateWindowExW.Call(0, uintptr(unsafe.Pointer(className)), uintptr(unsafe.Pointer(utf16("Cluster Server settings"))), wsUpdateDialog|wsClipChildren, 200, 130, uintptr(scaled(settingsWidth, dpi)), uintptr(scaled(560, dpi)), controller.ui.hwnd, 0, instance, 0)
	if hwnd == 0 { return fmt.Errorf("could not open the settings window: %v", err) }
	w := &windowsSettingsWindow{hwnd: hwnd, controller: controller, instance: instance, dpi: windowDPI(hwnd), names: nativeSettingSections(), buttons: map[uintptr]*panelButton{}}
	activeSettingsWindow = w
	w.useFonts()
	for i, name := range w.names {
		handle, err := w.button(buttonSection, name, idSettingSection+i)
		if err != nil { return err }
		w.sections = append(w.sections, handle)
	}
	if w.save, err = w.button(buttonPrimary, "Save", idSettingSave); err != nil { return err }
	if w.restart, err = w.button(buttonNormal, "Restart Cluster", idSettingRestart); err != nil { return err }
	if w.close, err = w.button(buttonNormal, "Close", idSettingClose); err != nil { return err }
	w.applyTheme(controller.ui.darkMode)
	w.open(0)
	procShowWindow.Call(hwnd, swShow)
	return nil
}

var settingsCallback = syscall.NewCallback(windowsSettingsWndProc)

func (w *windowsSettingsWindow) button(kind buttonKind, label string, id int) (uintptr, error) {
	handle, err := createControl("BUTTON", label, wsChild|wsVisible|wsTabStop|bsPushButton, 0, 0, 0, 0, w.hwnd, id, w.instance)
	if err == nil { w.buttons[handle] = &panelButton{kind: kind, label: label} }
	return handle, err
}

func (w *windowsSettingsWindow) useFonts() {
	font := func(size, weight int32, face string) uintptr { return createWindowsFont(-scaled(size, w.dpi), weight, face) }
	w.fonts = panelFonts{title: font(20, 700, clusterFontFace()), strong: font(14, 600, "Segoe UI"), body: font(14, 400, "Segoe UI"), small: font(12, 400, "Segoe UI")}
}

func (w *windowsSettingsWindow) applyTheme(dark bool) {
	w.theme = managerTheme(dark)
	if w.field != 0 { procDeleteObject.Call(w.field) }
	w.field, _, _ = procCreateSolidBrush.Call(gdiColor(w.theme.surface))
	applyImmersiveDarkMode(w.hwnd, dark)
	for _, row := range w.rows { if row.edit != 0 { applyImmersiveDarkMode(row.edit, dark) } }
	w.repaint()
}

func (w *windowsSettingsWindow) repaint() {
	procInvalidateRect.Call(w.hwnd, 0, 0)
	for handle := range w.buttons { procInvalidateRect.Call(handle, 0, 0) }
}

// open shows a section with the values as they are now.
func (w *windowsSettingsWindow) open(section int) {
	for _, row := range w.rows {
		for _, handle := range append(row.choices, row.edit) { if handle != 0 { delete(w.buttons, handle); procDestroyWindow.Call(handle) } }
	}
	w.current, w.rows, w.hovered = section, nil, 0
	for i, spec := range nativeSettingsForSection(w.names[section]) {
		row := &settingRow{spec: spec}
		value, _, err := settingDisplayValue(w.controller.options.root, spec)
		if err != nil { w.note, w.noteTone = "This couldn't be read: "+err.Error(), toneWarn }
		if spec.Sensitive { value = "" }
		row.value, row.saved = value, value
		if len(spec.Options) > 0 {
			for j, option := range spec.Options {
				if handle, err := w.button(buttonToggle, optionLabel(option), idSettingChoice+i*10+j); err == nil { row.choices = append(row.choices, handle) }
			}
		} else {
			style := uint32(wsChild | wsVisible | wsTabStop | esAutoHScroll)
			if spec.Sensitive { style |= esPassword }
			row.edit, _ = createControl("EDIT", value, style, 0, 0, 0, 0, w.hwnd, 0, w.instance)
			procSendMessageW.Call(row.edit, wmSetFont, w.fonts.body, 1)
			applyImmersiveDarkMode(row.edit, w.controller.ui.darkMode)
			if spec.Sensitive { procSendMessageW.Call(row.edit, emSetCueBanner, 1, uintptr(unsafe.Pointer(utf16("Leave empty to keep")))) }
		}
		w.rows = append(w.rows, row)
	}
	w.arrange()
}

func optionLabel(option string) string {
	switch option {
	case "true": return "On"
	case "false": return "Off"
	}
	return strings.ToUpper(option[:1]) + option[1:]
}

func (w *windowsSettingsWindow) arrange() {
	place := func(handle uintptr, x, y, width, height int32) { moveWindow(handle, scaled(x, w.dpi), scaled(y, w.dpi), scaled(width, w.dpi), scaled(height, w.dpi)) }
	for i, handle := range w.sections { place(handle, settingsMargin-8, 22+int32(i)*38, settingsRail, 34) }
	left, right := int32(settingsMargin+settingsRail+16), int32(settingsWidth-settingsMargin-14)
	y := int32(64)
	hdc, _, _ := user32.NewProc("GetDC").Call(w.hwnd)
	c := &canvas{hdc: hdc, dpi: w.dpi}
	for _, row := range w.rows {
		row.top = y
		if row.edit != 0 { place(row.edit, left+178, y+8, right-left-190, 20) }
		x := left + 168
		for i, handle := range row.choices {
			width, _ := c.measure(w.fonts.strong, optionLabel(row.spec.Options[i]), 200)
			place(handle, x, y+1, width+26, 32)
			x += width + 30
		}
		y += 44
		if row.spec.Help != "" { y += 18 }
	}
	user32.NewProc("ReleaseDC").Call(w.hwnd, hdc)
	height := max(y+76, 22+int32(len(w.sections))*38+30)
	place(w.save, left, height-54, 84, 36)
	place(w.restart, left+94, height-54, 134, 36)
	place(w.close, right-78, height-54, 78, 36)
	mode := uintptr(swHide)
	if w.changed { mode = swShow }
	procShowWindow.Call(w.restart, mode)
	var window, client winRect
	procGetWindowRect.Call(w.hwnd, uintptr(unsafe.Pointer(&window)))
	procGetClientRect.Call(w.hwnd, uintptr(unsafe.Pointer(&client)))
	frame := (window.bottom - window.top) - client.bottom
	procSetWindowPos.Call(w.hwnd, 0, 0, 0, uintptr(window.right-window.left), uintptr(scaled(height, w.dpi)+frame), swpNoMove|swpNoZOrder|swpNoActivate)
	w.repaint()
}

func (w *windowsSettingsWindow) draw(c *canvas, width, height int32) {
	t := w.theme
	c.fill(winRect{right: width + 1, bottom: height + 1}, t.background)
	left, right := int32(settingsMargin+settingsRail+16), int32(settingsWidth-settingsMargin-14)
	c.text(w.fonts.title, winRect{left, 20, right, 52}, t.text, textLeft|textMiddle|textOneLine, w.names[w.current])
	for _, row := range w.rows {
		c.text(w.fonts.strong, winRect{left, row.top + 7, left + 164, row.top + 28}, t.text, textLeft|textOneLine|textEllipsis, row.spec.Label)
		if row.edit != 0 {
			box := winRect{left + 168, row.top, right, row.top + 34}
			c.fillRound(box, 9, t.surface)
			c.strokeRound(box, 9, t.border, 1)
		}
		c.text(w.fonts.small, winRect{left + 168, row.top + 38, right, row.top + 58}, t.muted, textLeft|textOneLine|textEllipsis, row.spec.Help)
	}
	if w.note != "" {
		x := left + 94
		if w.changed { x += 144 }
		ink := t.muted
		if w.noteTone >= toneWarn { ink = t.tone(w.noteTone) }
		c.text(w.fonts.small, winRect{x, height - 54, right - 88, height - 18}, ink, textLeft|textMiddle|textOneLine|textEllipsis, w.note)
	}
}

func (w *windowsSettingsWindow) saveSection() {
	saved := 0
	for _, row := range w.rows {
		value := row.value
		if row.edit != 0 { value = strings.TrimSpace(getWindowText(row.edit)) }
		if value == row.saved || (row.spec.Sensitive && value == "") { continue }
		if err := saveNativeSetting(w.controller.options.root, row.spec, value, false); err != nil {
			w.note, w.noteTone = row.spec.Label+": "+err.Error(), toneWarn
			w.repaint()
			return
		}
		fmt.Printf("Setting saved: %s\n", row.spec.Label)
		row.saved = value
		saved++
		w.changed = w.changed || row.spec.Restart
	}
	w.note, w.noteTone = "Saved", toneOK
	if saved == 0 { w.note = "Nothing changed" }
	if w.changed && saved > 0 { w.note = "Saved. Used after a restart" }
	w.controller.ui.refreshFacts()
	w.arrange()
}

func windowsSettingsWndProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) uintptr {
	w := activeSettingsWindow
	if w != nil && w.hwnd == hwnd && w.theme.text|w.theme.background != 0 {
		switch msg {
		case wmPaint:
			paintBuffered(hwnd, w.dpi, w.draw)
			return 0
		case wmEraseBkgnd: return 1
		case wmSetCursor:
			target := wParam
			if w.buttons[target] == nil { target = 0 }
			if target != w.hovered {
				for _, handle := range []uintptr{w.hovered, target} { if handle != 0 { procInvalidateRect.Call(handle, 0, 0) } }
				w.hovered = target
			}
		case wmCtlColorEdit, wmCtlColorStatic:
			procSetTextColor.Call(wParam, gdiColor(w.theme.text))
			procSetBkColor.Call(wParam, gdiColor(w.theme.surface))
			return w.field
		case wmDrawItem:
			dis := (*drawItemStruct)(unsafe.Pointer(lParam))
			if button := w.buttons[dis.hwndItem]; button != nil {
				look := *button
				look.behind = w.theme.background
				for i, handle := range w.sections { if handle == dis.hwndItem { look.on = i == w.current } }
				for _, row := range w.rows { for i, handle := range row.choices { if handle == dis.hwndItem { look.on = strings.EqualFold(row.value, row.spec.Options[i]) } } }
				paintButton(dis, look, w.theme, w.fonts.strong, w.dpi, w.hovered == dis.hwndItem)
				return 1
			}
		case wmCommand:
			w.command(int(wParam & 0xffff))
			return 0
		case wmDpiChanged:
			w.dpi = int32(wParam & 0xffff)
			w.useFonts()
			suggested := (*winRect)(unsafe.Pointer(lParam))
			procSetWindowPos.Call(hwnd, 0, uintptr(suggested.left), uintptr(suggested.top), uintptr(suggested.right-suggested.left), uintptr(suggested.bottom-suggested.top), swpNoZOrder|swpNoActivate)
			w.open(w.current)
			return 0
		case wmClose:
			procDestroyWindow.Call(hwnd)
			return 0
		case wmDestroy:
			activeSettingsWindow = nil
			return 0
		}
	}
	result, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
	return result
}

func (w *windowsSettingsWindow) command(id int) {
	switch {
	case id >= idSettingSection && id < idSettingSection+len(w.sections):
		w.note = ""
		w.open(id - idSettingSection)
	case id == idSettingSave: w.saveSection()
	case id == idSettingRestart:
		procDestroyWindow.Call(w.hwnd)
		w.controller.ConfirmRestart()
	case id == idSettingClose, id == 2: procDestroyWindow.Call(w.hwnd)
	case id >= idSettingChoice && (id-idSettingChoice)/10 < len(w.rows):
		row := w.rows[(id-idSettingChoice)/10]
		if choice := (id - idSettingChoice) % 10; choice < len(row.spec.Options) { row.value = row.spec.Options[choice]; w.repaint() }
	}
}
