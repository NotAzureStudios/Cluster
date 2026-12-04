import { forwardRef, useImperativeHandle, useRef, type InputHTMLAttributes, type ReactNode } from "react";
import { ClusterIcon } from "./ClusterIcon";

/**
 * The one search box: icon, input and a clear button, on a filled field.
 * Takes the same props as an input; `className` goes on the field so a page
 * can size it, `trailing` sits before the clear button (a count, a shortcut).
 * Clearing fires the input's normal change event, so `onChange` handlers keep
 * working; pass `onClear` to handle it yourself.
 */
export const ClusterSearchField = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { trailing?: ReactNode; onClear?: () => void; inputClassName?: string }>(function ClusterSearchField({ className = "", inputClassName = "", trailing, onClear, ...props }, forwarded) {
  const input = useRef<HTMLInputElement | null>(null);
  useImperativeHandle(forwarded, () => input.current as HTMLInputElement);
  const hasValue = props.value !== undefined ? String(props.value).length > 0 : false;
  function clear() {
    const element = input.current;
    if (onClear) onClear();
    else if (element) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, "");
      element.dispatchEvent(new Event("input", { bubbles: true }));
    }
    element?.focus();
  }
  return <div className={`cluster-search ${className}`.trim()} data-disabled={props.disabled ? "" : undefined} onPointerDown={(event) => { if (event.target === event.currentTarget) { event.preventDefault(); input.current?.focus(); } }}>
    <ClusterIcon name="search" aria-hidden="true" />
    <input {...props} ref={input} type="search" className={`cluster-search__input ${inputClassName}`.trim()} autoComplete={props.autoComplete ?? "off"} spellCheck={props.spellCheck ?? false} />
    {trailing}
    {hasValue && !props.disabled && !props.readOnly ? <button type="button" className="cluster-search__clear" aria-label="Clear search" tabIndex={-1} onPointerDown={(event) => event.preventDefault()} onClick={clear}><ClusterIcon name="close" aria-hidden="true" /></button> : null}
  </div>;
});
