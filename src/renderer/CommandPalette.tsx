import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocale } from './i18n';
import { Icon } from './ui';

export interface PaletteAction {
  id: string;
  group: string;
  icon: string;
  label: string;
  hint?: string;
  keywords: string;
  shortcut?: string;
  run: () => void;
}

export function CommandPalette({
  actions,
  onClose,
}: {
  actions: PaletteAction[];
  onClose: () => void;
}) {
  const { bi } = useLocale();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return actions;
    return actions.filter((a) => {
      const hay = `${a.group} ${a.label} ${a.hint ?? ''} ${a.keywords}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [actions, q]);

  useEffect(() => {
    setActive(0);
  }, [q]);

  useEffect(() => {
    if (active >= filtered.length && filtered.length > 0) setActive(filtered.length - 1);
  }, [filtered.length, active]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('.pal-item.on');
    el?.scrollIntoView({ block: 'nearest' });
  }, [active, filtered]);

  useEffect(() => {
    setTimeout(() => inputRef.current?.focus(), 10);
  }, []);

  const runAction = (a: PaletteAction | undefined) => {
    if (!a) return;
    onClose();
    a.run();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length) setActive((i) => (i + 1) % filtered.length);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length) setActive((i) => (i - 1 + filtered.length) % filtered.length);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      runAction(filtered[active]);
    }
  };

  const grouped = useMemo(() => {
    const map = new Map<string, PaletteAction[]>();
    for (const a of filtered) {
      const arr = map.get(a.group);
      if (arr) arr.push(a);
      else map.set(a.group, [a]);
    }
    return [...map.entries()];
  }, [filtered]);

  return (
    <div
      className="palette-mask"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={onKeyDown}
      data-testid="command-palette"
    >
      <div className="palette" role="dialog" aria-label={bi('命令面板', 'Command Palette')}>
        <div className="pal-head">
          <Icon name="command" size={16} />
          <input
            ref={inputRef}
            className="pal-input"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={bi('输入页面、项目、文件夹、主题或动作（中/英文均可）…', 'Type a view, project, folder, theme, or action…')}
            data-testid="palette-input"
          />
          <kbd className="kbd-light">Esc</kbd>
        </div>
        <div className="pal-list" ref={listRef}>
          {!filtered.length ? (
            <div className="muted small pad" style={{ textAlign: 'center', padding: '24px 12px' }}>
              {bi('没有匹配的命令，换个关键词试试。', 'No matching commands.')}
            </div>
          ) : (
            grouped.map(([group, list]) => (
              <div key={group}>
                <div className="pal-group">{group}</div>
                {list.map((a) => {
                  const idx = filtered.indexOf(a);
                  return (
                    <button
                      key={a.id}
                      type="button"
                      className={`pal-item ${idx === active ? 'on' : ''}`}
                      onMouseEnter={() => setActive(idx)}
                      onClick={() => runAction(a)}
                      data-testid="palette-item"
                    >
                      <Icon name={a.icon} size={15} />
                      <span className="pal-item-main">
                        <span className="pal-item-label">{a.label}</span>
                        {a.hint && <span className="pal-item-hint">{a.hint}</span>}
                      </span>
                      {a.shortcut && <kbd className="kbd-light">{a.shortcut}</kbd>}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
        <div className="pal-foot">
          <span><kbd className="kbd-light">↑↓</kbd> {bi('选择', 'Navigate')}</span>
          <span><kbd className="kbd-light">Enter</kbd> {bi('执行', 'Run')}</span>
          <span><kbd className="kbd-light">Esc</kbd> {bi('关闭', 'Close')}</span>
          <span className="spacer" />
          <span className="muted">{filtered.length} {bi('条可用命令', 'commands')}</span>
        </div>
      </div>
    </div>
  );
}
