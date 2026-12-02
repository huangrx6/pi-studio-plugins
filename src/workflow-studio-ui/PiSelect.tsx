import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface PiSelectOption {
  value: string;
  label: string;
  description?: string;
}

interface PiSelectProps {
  value: string;
  options: PiSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  compact?: boolean;
  style?: React.CSSProperties;
  ariaLabel?: string;
}

export function PiSelect({
  value,
  options,
  onChange,
  placeholder = '请选择',
  disabled = false,
  compact = false,
  style,
  ariaLabel,
}: PiSelectProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});

  const selected = options.find((o) => o.value === value);

  const reposition = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const desiredWidth = Math.max(rect.width, 168);
    const width = Math.min(desiredWidth, window.innerWidth - 16);
    const estHeight = Math.min(options.length * 34 + 12, 260);
    const roomBelow = window.innerHeight - rect.bottom - 10;
    const roomAbove = rect.top - 10;
    const showAbove = roomBelow < estHeight && roomAbove > roomBelow;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));

    setMenuStyle({
      position: 'fixed',
      left: `${Math.round(left)}px`,
      width: `${Math.round(width)}px`,
      ...(showAbove
        ? {
            bottom: `${Math.round(window.innerHeight - rect.top + 6)}px`,
            top: 'auto',
            maxHeight: `${Math.max(120, Math.round(roomAbove))}px`,
          }
        : {
            top: `${Math.round(rect.bottom + 6)}px`,
            bottom: 'auto',
            maxHeight: `${Math.max(120, Math.round(roomBelow))}px`,
          }),
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    reposition();
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(ev: PointerEvent) {
      const target = ev.target as Node | null;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    }
    function onKeyDown(ev: KeyboardEvent) {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    function onWindowChange() {
      reposition();
    }
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onWindowChange);
    window.addEventListener('scroll', onWindowChange, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onWindowChange);
      window.removeEventListener('scroll', onWindowChange, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        className={`wf-select-trigger ${compact ? 'is-compact' : ''} ${open ? 'is-open' : ''}`}
        style={style}
        onClick={(e) => {
          e.stopPropagation();
          if (!disabled) setOpen((v) => !v);
        }}
      >
        <span className={selected ? 'wf-select-value' : 'wf-select-placeholder'}>
          {selected ? selected.label : placeholder}
        </span>
        <ChevronDown size={13} className="wf-select-chevron" />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="wf-select-menu"
            role="listbox"
            style={menuStyle}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {options.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`wf-select-option ${isSelected ? 'is-selected' : ''}`}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                >
                  <span className="wf-select-option-body">
                    <span className="wf-select-option-label">{opt.label}</span>
                    {opt.description && <small className="wf-select-option-desc">{opt.description}</small>}
                  </span>
                  <span className="wf-select-check" aria-hidden="true">
                    {isSelected && <Check size={13} />}
                  </span>
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
