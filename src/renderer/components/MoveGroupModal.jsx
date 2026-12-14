import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '@/components/ui/Button.jsx';
import Select from '@/components/ui/Select.jsx';
import { useDialog } from '@/lib/useDialog.js';

// Bulk "Move to group": an existing group, no group, or a new group made on the spot. A profile keeps
// exactly one group; for several lists at once use tags.
export default function MoveGroupModal({ count, groups = [], busy, onClose, onMove }) {
  const { t } = useTranslation('profiles');
  const { dialogRef } = useDialog({ onClose, closeOnEscape: !busy });
  const [target, setTarget] = useState(groups.length ? String(groups[0].id) : '__none__'); // group id | __none__ | __new__
  const [newName, setNewName] = useState('');
  const ready = target !== '__new__' || newName.trim().length > 0;
  const submit = () => {
    if (!ready || busy) return;
    if (target === '__new__') onMove({ newGroupName: newName.trim() });
    else onMove({ groupId: target === '__none__' ? null : Number(target) });
  };
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4" onClick={busy ? undefined : onClose}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={t('moveGroup.ariaLabel')} tabIndex={-1} className="w-full max-w-sm rounded-xl border border-border bg-card shadow-2xl p-5" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-sm font-semibold text-foreground">{t('moveGroup.title')}</h3>
        <p className="text-xs text-muted-foreground mt-1">{t('moveGroup.subtitle')}</p>
        <p className="text-xs text-muted mt-2">{t('moveGroup.selected', { count })}</p>
        <label htmlFor="pf-move-group" className="block text-xs font-medium text-muted mt-4 mb-1.5">{t('moveGroup.group')}</label>
        <Select id="pf-move-group" value={target} onChange={(e) => setTarget(e.target.value)} className="w-full bg-input-background border border-border rounded px-3 py-2 text-sm text-foreground outline-none focus:border-primary">
          {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          <option value="__none__">{t('moveGroup.ungrouped')}</option>
          <option value="__new__">{t('moveGroup.newGroup')}</option>
        </Select>
        {target === '__new__' && (
          <input
            autoFocus
            aria-label={t('moveGroup.newGroupName')}
            value={newName}
            maxLength={80}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
            placeholder={t('moveGroup.newGroupPlaceholder')}
            className="mt-3 w-full bg-input-background border border-border rounded px-3 py-2 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary"
          />
        )}
        <div className="mt-5 flex gap-2 justify-end">
          <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
          <Button size="sm" variant="primary" disabled={busy || !ready} onClick={submit}>{t('moveGroup.move')}</Button>
        </div>
      </div>
    </div>
  );
}
