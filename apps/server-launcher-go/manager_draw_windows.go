//go:build windows

package main

// Drawing for the Server Manager's windows: rounded, antialiased shapes from
// GDI+, text from GDI, everything sized in 96-dpi units and scaled to the
// display it's on.
import (
	_ "embed"
	"math"
	"sync"
	"syscall"
	"unsafe"
)

//go:embed fonts/Comfortaa-Bold.ttf
var comfortaaBold []byte

var (
	gdiplus = syscall.NewLazyDLL("gdiplus.dll")

	gdipStartup            = gdiplus.NewProc("GdiplusStartup")
	gdipFromHDC            = gdiplus.NewProc("GdipCreateFromHDC")
	gdipDeleteGraphics     = gdiplus.NewProc("GdipDeleteGraphics")
	gdipSmoothing          = gdiplus.NewProc("GdipSetSmoothingMode")
	gdipSolidFill          = gdiplus.NewProc("GdipCreateSolidFill")
	gdipDeleteBrush        = gdiplus.NewProc("GdipDeleteBrush")
	gdipCreatePen          = gdiplus.NewProc("GdipCreatePen1")
	gdipPenCaps            = gdiplus.NewProc("GdipSetPenLineCap197819")
	gdipPenJoin            = gdiplus.NewProc("GdipSetPenLineJoin")
	gdipDeletePen          = gdiplus.NewProc("GdipDeletePen")
	gdipCreatePath         = gdiplus.NewProc("GdipCreatePath")
	gdipDeletePath         = gdiplus.NewProc("GdipDeletePath")
	gdipPathArc            = gdiplus.NewProc("GdipAddPathArcI")
	gdipClosePath          = gdiplus.NewProc("GdipClosePathFigure")
	gdipFillPath           = gdiplus.NewProc("GdipFillPath")
	gdipDrawPath           = gdiplus.NewProc("GdipDrawPath")
	gdipFillEllipse        = gdiplus.NewProc("GdipFillEllipseI")
	gdipDrawLines          = gdiplus.NewProc("GdipDrawLines")
	gdipBitmapFromScan     = gdiplus.NewProc("GdipCreateBitmapFromScan0")
	gdipImageGraphics      = gdiplus.NewProc("GdipGetImageGraphicsContext")
	gdipIconFromBitmap     = gdiplus.NewProc("GdipCreateHICONFromBitmap")
	gdipBitmapFromIcon     = gdiplus.NewProc("GdipCreateBitmapFromHICON")
	gdipDrawImage          = gdiplus.NewProc("GdipDrawImageRectI")
	gdipInterpolation      = gdiplus.NewProc("GdipSetInterpolationMode")
	gdipDisposeImage       = gdiplus.NewProc("GdipDisposeImage")

	procBeginPaint         = user32.NewProc("BeginPaint")
	procEndPaint           = user32.NewProc("EndPaint")
	procDestroyIcon        = user32.NewProc("DestroyIcon")
	procIsDialogMessage    = user32.NewProc("IsDialogMessageW")
	procGetDpiForWindow    = user32.NewProc("GetDpiForWindow")
	procDpiContext         = user32.NewProc("SetProcessDpiAwarenessContext")
	procIsZoomed           = user32.NewProc("IsZoomed")
	procCreateCompatibleDC = gdi32.NewProc("CreateCompatibleDC")
	procCreateCompatible   = gdi32.NewProc("CreateCompatibleBitmap")
	procBitBlt             = gdi32.NewProc("BitBlt")
	procDeleteDC           = gdi32.NewProc("DeleteDC")
	procAddFontMem         = gdi32.NewProc("AddFontMemResourceEx")
)

// Every window is laid out in 96-dpi units; without this Windows draws it small
// and stretches it, which is what made the text blurry on scaled displays.
func useDisplayScaling() {
	if procDpiContext.Find() == nil {
		procDpiContext.Call(^uintptr(3)) // per monitor, version 2
	}
}

// useDarkMenus makes the pop-up menus match the window. Windows offers this only
// by number, and only since version 1809; older versions keep their own look.
func useDarkMenus(dark bool) {
	var major, minor, build uint32
	syscall.NewLazyDLL("ntdll.dll").NewProc("RtlGetNtVersionNumbers").Call(uintptr(unsafe.Pointer(&major)), uintptr(unsafe.Pointer(&minor)), uintptr(unsafe.Pointer(&build)))
	if major < 10 || build&0xFFFF < 17763 { return }
	library := syscall.NewLazyDLL("uxtheme.dll")
	if library.Load() != nil { return }
	const setPreferredMode, refreshMenus = 135, 136
	mode := uintptr(3) // light
	if dark { mode = 2 }
	find := kernel32.NewProc("GetProcAddress")
	if set, _, _ := find.Call(library.Handle(), setPreferredMode); set != 0 { syscall.SyscallN(set, mode) }
	if refresh, _, _ := find.Call(library.Handle(), refreshMenus); refresh != 0 { syscall.SyscallN(refresh) }
}

func windowDPI(hwnd uintptr) int32 {
	if procGetDpiForWindow.Find() != nil { return 96 }
	dpi, _, _ := procGetDpiForWindow.Call(hwnd)
	if dpi < 72 { return 96 }
	return int32(dpi)
}

func scaled(value, dpi int32) int32 { return int32(math.Round(float64(value) * float64(dpi) / 96)) }

type panelTheme struct {
	background, surface, hover, pressed, border uint32
	text, muted, faint                          uint32
	accent, onAccent, link, ok, warn, bad       uint32
}

func managerTheme(dark bool) panelTheme {
	if dark {
		return panelTheme{background: 0x15181C, surface: 0x1D2228, hover: 0x272D35, pressed: 0x20252C, border: 0x2B323A,
			text: 0xECEFF3, muted: 0x97A3AF, faint: 0x5B6671, accent: 0x57C1FF, onAccent: 0x06202F, link: 0x57C1FF, ok: 0x43C684, warn: 0xE8AE3E, bad: 0xF26D74}
	}
	return panelTheme{background: 0xF5F7F9, surface: 0xFFFFFF, hover: 0xE8EDF2, pressed: 0xDDE4EB, border: 0xD9DFE5,
		text: 0x0B0D0F, muted: 0x596066, faint: 0xA3ACB5, accent: 0x57C1FF, onAccent: 0x06202F, link: 0x0A6CA3, ok: 0x1C9A5B, warn: 0xB97A00, bad: 0xD03D45}
}

func (t panelTheme) tone(tone rowTone) uint32 {
	switch tone {
	case toneOK: return t.ok
	case toneBusy: return t.accent
	case toneWarn: return t.warn
	case toneBad: return t.bad
	}
	return t.faint
}

func gdiColor(rgb uint32) uintptr { return uintptr(rgbColor(byte(rgb>>16), byte(rgb>>8), byte(rgb))) }

// blend mixes a little of one color into another, for tinted surfaces.
func blend(base, tint uint32, share float64) uint32 {
	mix := func(shift uint) uint32 {
		a, b := float64(base>>shift&0xff), float64(tint>>shift&0xff)
		return uint32(math.Round(a+(b-a)*share)) << shift
	}
	return mix(16) | mix(8) | mix(0)
}

var startGDIPlus = sync.OnceValue(func() bool {
	input := struct {
		version  uint32
		callback uintptr
		noThread int32
		noCodecs int32
	}{version: 1}
	var token uintptr
	status, _, _ := gdipStartup.Call(uintptr(unsafe.Pointer(&token)), uintptr(unsafe.Pointer(&input)), 0)
	return status == 0
})

var clusterFontFace = sync.OnceValue(func() string {
	var loaded uint32
	handle, _, _ := procAddFontMem.Call(uintptr(unsafe.Pointer(&comfortaaBold[0])), uintptr(len(comfortaaBold)), 0, uintptr(unsafe.Pointer(&loaded)))
	if handle == 0 { return "Segoe UI" }
	return "Comfortaa"
})

type canvas struct {
	hdc uintptr
	g   uintptr
	dpi int32
}

func newCanvas(hdc uintptr, dpi int32) *canvas {
	c := &canvas{hdc: hdc, dpi: dpi}
	if startGDIPlus() {
		gdipFromHDC.Call(hdc, uintptr(unsafe.Pointer(&c.g)))
		gdipSmoothing.Call(c.g, 4)
	}
	procSetBkMode.Call(hdc, transparent)
	return c
}

func (c *canvas) close() { if c.g != 0 { gdipDeleteGraphics.Call(c.g); c.g = 0 } }

func (c *canvas) rect(r winRect) winRect {
	return winRect{scaled(r.left, c.dpi), scaled(r.top, c.dpi), scaled(r.right, c.dpi), scaled(r.bottom, c.dpi)}
}

const opaque = 0xFF000000

func (c *canvas) brush(rgb uint32, use func(uintptr)) {
	var brush uintptr
	gdipSolidFill.Call(uintptr(opaque|rgb), uintptr(unsafe.Pointer(&brush)))
	use(brush)
	gdipDeleteBrush.Call(brush)
}

func (c *canvas) pen(rgb uint32, width float32, use func(uintptr)) {
	var pen uintptr
	gdipCreatePen.Call(uintptr(opaque|rgb), uintptr(math.Float32bits(width*float32(c.dpi)/96)), 2, uintptr(unsafe.Pointer(&pen)))
	gdipPenCaps.Call(pen, 2, 2, 0)
	gdipPenJoin.Call(pen, 2)
	use(pen)
	gdipDeletePen.Call(pen)
}

func (c *canvas) roundPath(r winRect, radius int32, use func(uintptr)) {
	r = c.rect(r)
	d := scaled(radius, c.dpi) * 2
	w, h := r.right-r.left-1, r.bottom-r.top-1
	if d > w { d = w }
	if d > h { d = h }
	if d < 1 { d = 1 }
	var path uintptr
	gdipCreatePath.Call(0, uintptr(unsafe.Pointer(&path)))
	arc := func(x, y int32, start float32) {
		gdipPathArc.Call(path, uintptr(x), uintptr(y), uintptr(d), uintptr(d), uintptr(math.Float32bits(start)), uintptr(math.Float32bits(90)))
	}
	arc(r.left, r.top, 180); arc(r.left+w-d, r.top, 270); arc(r.left+w-d, r.top+h-d, 0); arc(r.left, r.top+h-d, 90)
	gdipClosePath.Call(path)
	use(path)
	gdipDeletePath.Call(path)
}

func (c *canvas) fillRound(r winRect, radius int32, rgb uint32) {
	c.roundPath(r, radius, func(path uintptr) { c.brush(rgb, func(brush uintptr) { gdipFillPath.Call(c.g, brush, path) }) })
}

func (c *canvas) strokeRound(r winRect, radius int32, rgb uint32, width float32) {
	c.roundPath(r, radius, func(path uintptr) { c.pen(rgb, width, func(pen uintptr) { gdipDrawPath.Call(c.g, pen, path) }) })
}

func (c *canvas) fill(r winRect, rgb uint32) {
	r = c.rect(r)
	if r.bottom == r.top { r.bottom++ }
	brush, _, _ := procCreateSolidBrush.Call(gdiColor(rgb))
	procFillRect.Call(c.hdc, uintptr(unsafe.Pointer(&r)), brush)
	procDeleteObject.Call(brush)
}

func (c *canvas) circle(x, y, size int32, rgb uint32) {
	c.brush(rgb, func(brush uintptr) {
		d := uintptr(scaled(size, c.dpi))
		gdipFillEllipse.Call(c.g, brush, uintptr(scaled(x, c.dpi)), uintptr(scaled(y, c.dpi)), d, d)
	})
}

// line draws through points given in a 20-unit square placed at x, y.
func (c *canvas) line(x, y, size int32, rgb uint32, width float32, points ...float32) {
	scale := float32(size) / 20 * float32(c.dpi) / 96
	left, top := float32(scaled(x, c.dpi)), float32(scaled(y, c.dpi))
	placed := make([]float32, len(points))
	for i := 0; i+1 < len(points); i += 2 { placed[i], placed[i+1] = left+points[i]*scale, top+points[i+1]*scale }
	c.pen(rgb, width, func(pen uintptr) { gdipDrawLines.Call(c.g, pen, uintptr(unsafe.Pointer(&placed[0])), uintptr(len(points)/2)) })
}

// toneIcon is a row's state: a check, a mark for attention, dots while busy.
func (c *canvas) toneIcon(x, y, size int32, tone rowTone, theme panelTheme) {
	c.circle(x, y, size, theme.tone(tone))
	ink := theme.background
	switch tone {
	case toneOK: c.line(x, y, size, ink, 2, 6, 10.4, 9, 13.2, 14.2, 7.2)
	case toneWarn, toneBad:
		c.line(x, y, size, ink, 2, 10, 5.4, 10, 10.6)
		c.line(x, y, size, ink, 2.2, 10, 14.2, 10, 14.3)
	case toneBusy: for _, at := range []float32{6, 10, 14} { c.line(x, y, size, ink, 2.2, at, 10, at, 10.1) }
	default: c.line(x, y, size, ink, 2, 6.4, 10, 13.6, 10)
	}
}

const (
	textLeft     = 0x0
	textCenter   = 0x1
	textRight    = 0x2
	textMiddle   = 0x4
	textWrap     = 0x10
	textOneLine  = 0x20
	textMeasure  = 0x400
	textNoPrefix = 0x800
	textEllipsis = 0x8000
)

// text draws in 96-dpi units and returns the height it used.
func (c *canvas) text(font uintptr, r winRect, rgb uint32, flags uintptr, value string) int32 {
	if value == "" { return 0 }
	r = c.rect(r)
	old, _, _ := procSelectObject.Call(c.hdc, font)
	procSetTextColor.Call(c.hdc, gdiColor(rgb))
	height, _, _ := procDrawTextW.Call(c.hdc, uintptr(unsafe.Pointer(utf16(value))), ^uintptr(0), uintptr(unsafe.Pointer(&r)), flags|textNoPrefix)
	procSelectObject.Call(c.hdc, old)
	return int32(math.Ceil(float64(height) * 96 / float64(c.dpi)))
}

func (c *canvas) measure(font uintptr, value string, width int32) (w, h int32) {
	if value == "" { return 0, 0 }
	r := winRect{right: scaled(width, c.dpi)}
	old, _, _ := procSelectObject.Call(c.hdc, font)
	procDrawTextW.Call(c.hdc, uintptr(unsafe.Pointer(utf16(value))), ^uintptr(0), uintptr(unsafe.Pointer(&r)), textMeasure|textWrap|textNoPrefix)
	procSelectObject.Call(c.hdc, old)
	back := func(v int32) int32 { return int32(math.Ceil(float64(v) * 96 / float64(c.dpi))) }
	return back(r.right), back(r.bottom)
}

/* ---- Buttons ---- */

type buttonKind int

const (
	buttonNormal buttonKind = iota
	buttonPrimary
	buttonDanger
	buttonLink
	buttonMore
	buttonClose
	buttonToggle
	buttonSection // like a toggle, in a list down the side
)

type panelButton struct {
	kind  buttonKind
	label string
	on    bool
	// behind is the surface the button sits on, showing at its rounded corners.
	behind uint32
}

func (c *canvas) button(b panelButton, width, height int32, theme panelTheme, font uintptr, hover, pressed, focused, disabled bool) {
	area := winRect{right: width, bottom: height}
	c.fill(area, b.behind)
	face, ink, edge := theme.surface, theme.text, theme.border
	switch b.kind {
	case buttonPrimary: face, ink, edge = theme.accent, theme.onAccent, theme.accent
	case buttonDanger: face, ink, edge = theme.bad, theme.background, theme.bad
	case buttonLink, buttonMore, buttonClose: face, edge, ink = b.behind, b.behind, theme.link
	case buttonToggle, buttonSection:
		face, edge, ink = b.behind, b.behind, theme.muted
		if b.on { face, edge, ink = blend(b.behind, theme.accent, 0.16), blend(b.behind, theme.accent, 0.16), theme.link }
	}
	if b.kind == buttonMore || b.kind == buttonClose { ink = theme.muted }
	if hover && !disabled {
		if b.kind == buttonPrimary || b.kind == buttonDanger { face = blend(face, 0xFFFFFF, 0.14); edge = face } else { face = theme.hover; if b.kind != buttonNormal { edge = face } }
	}
	if pressed && !disabled { face = blend(face, theme.background, 0.25); if b.kind != buttonNormal { edge = face } }
	if disabled { ink = theme.faint; if b.kind == buttonPrimary { face, edge = theme.surface, theme.border } }
	radius := int32(4)
	if b.kind == buttonClose { radius = height / 2 }
	c.fillRound(area, radius, face)
	c.strokeRound(area, radius, edge, 1)
	if focused { c.strokeRound(winRect{1, 1, width - 1, height - 1}, radius, theme.accent, 1.6) }
	switch b.kind {
	case buttonMore:
		for i := int32(-1); i <= 1; i++ { c.circle(width/2-2+i*7, height/2-2, 4, ink) }
	case buttonClose:
		c.line((width-20)/2, (height-20)/2, 20, ink, 1.6, 6.5, 6.5, 13.5, 13.5)
		c.line((width-20)/2, (height-20)/2, 20, ink, 1.6, 13.5, 6.5, 6.5, 13.5)
	case buttonSection:
		c.text(font, winRect{12, 0, width - 8, height}, ink, textLeft|textMiddle|textOneLine|textEllipsis, b.label)
	default:
		c.text(font, area, ink, textCenter|textMiddle|textOneLine|textEllipsis, b.label)
	}
}

/* ---- Tray icon ---- */

// statusIcon is the Cluster icon with a dot for how the server is doing.
func statusIcon(base uintptr, rgb uint32) uintptr {
	if !startGDIPlus() { return 0 }
	const size = 32
	var bitmap, g, icon uintptr
	gdipBitmapFromScan.Call(size, size, 0, 0x26200A, 0, uintptr(unsafe.Pointer(&bitmap)))
	if bitmap == 0 { return 0 }
	defer gdipDisposeImage.Call(bitmap)
	gdipImageGraphics.Call(bitmap, uintptr(unsafe.Pointer(&g)))
	gdipSmoothing.Call(g, 4)
	gdipInterpolation.Call(g, 7)
	c := &canvas{g: g, dpi: 96}
	dotX, dotY, dot := int32(17), int32(17), int32(15)
	if base != 0 {
		var picture uintptr
		gdipBitmapFromIcon.Call(base, uintptr(unsafe.Pointer(&picture)))
		if picture != 0 { gdipDrawImage.Call(g, picture, 0, 0, size, size); gdipDisposeImage.Call(picture) }
	} else { dotX, dotY, dot = 4, 4, 24 }
	c.circle(dotX-2, dotY-2, dot+4, 0x15181C)
	c.circle(dotX, dotY, dot, rgb)
	c.close()
	gdipIconFromBitmap.Call(bitmap, uintptr(unsafe.Pointer(&icon)))
	return icon
}
