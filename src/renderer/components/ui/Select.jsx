import React, { useState } from 'react';
import Combobox from '@/components/ui/Combobox.jsx';

// Drop-in for <select>. A short list stays the native control (styled by the global select rule in index.css);
// a long one (more than LONG_LIST options) becomes the searchable Combobox: type to filter, keyboard, max 280 px,
// flips up when there is no room. It takes the same props and calls onChange with an event-like { target: { value } },
// so existing handlers keep working. <option> and <optgroup> children are read as the options.
export const LONG_LIST = 10;

const textOf = (node) => React.Children.toArray(node).map((c) => (typeof c === 'string' || typeof c === 'number' ? String(c) : (React.isValidElement(c) ? textOf(c.props.children) : ''))).join('');

function collect(children, out) {
  React.Children.forEach(children, (c) => {
    if (!React.isValidElement(c)) return;
    if (c.type === 'option') out.push({ value: String(c.props.value ?? textOf(c.props.children)), label: textOf(c.props.children), disabled: Boolean(c.props.disabled) });
    else if (c.type === 'optgroup' || c.type === React.Fragment) collect(c.props.children, out);
  });
  return out;
}

// Layout classes of the original select (width, height, margins, flex) carry over to the combobox button; its look
// (border, padding, arrow) is the combobox's own.
const KEEP = /^(w-|h-|min-w|max-w|flex|shrink|grow|self-|m[tbxy]?-|m[se]-|col-span|text-(xs|sm|\[))/;
const layoutOnly = (cls) => String(cls || '').split(/\s+/).filter((t) => KEEP.test(t.replace(/^(sm|md|lg|xl):/, ''))).join(' ');

const Select = React.forwardRef(function Select({ children, value, defaultValue, onChange, className, style, id, title, disabled, ...rest }, ref) {
  const options = collect(children, []);
  const [inner, setInner] = useState(defaultValue ?? '');
  if (options.length <= LONG_LIST) {
    return <select ref={ref} id={id} title={title} disabled={disabled} className={className} style={style} value={value} defaultValue={defaultValue} onChange={onChange} {...rest}>{children}</select>;
  }
  const controlled = value !== undefined;
  const current = controlled ? String(value ?? '') : String(inner);
  const change = (v) => { if (!controlled) setInner(v); if (onChange) onChange({ target: { value: v }, currentTarget: { value: v } }); };
  return (
    <span title={title} className={`block min-w-0 ${layoutOnly(className).includes('w-') ? '' : 'w-full'}`}>
      <Combobox
        id={id}
        value={current}
        onChange={change}
        options={options}
        disabled={disabled}
        label={rest['aria-label']}
        className={layoutOnly(className)}
      />
    </span>
  );
});

export default Select;
