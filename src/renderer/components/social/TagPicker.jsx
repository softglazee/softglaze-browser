import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, Save, Trash2, X as XIcon } from 'lucide-react';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { addTags } from '@/lib/socialPosts.mjs';
import { fieldCls, hintCls, labelCls, secondaryBtn } from './ui.js';

// Tag chips for one post, with the saved named tag lists (a setting) to add in one click.
export default function TagPicker({ tags, onChange, initialLists = [] }) {
  const { t } = useTranslation('socialPosts');
  const [lists, setLists] = useState(initialLists);
  const [text, setText] = useState('');
  const [pick, setPick] = useState('');
  const [name, setName] = useState('');
  const [msg, setMsg] = useState('');
  useEffect(() => { setLists(initialLists); }, [initialLists]);

  const add = (value) => { const next = addTags(tags, value); if (next.length !== tags.length) onChange(next); };
  async function persist(next) {
    try { setLists((await softglazeApi.social.setTagLists({ lists: next })).lists); setMsg(''); } catch (e) { setMsg(e.message); }
  }
  const chosen = lists.find((l) => l.name === pick);

  return (
    <div className="space-y-3">
      <div>
        <label className={labelCls} htmlFor="tag-input">{t('tags.label')}</label>
        <div className="flex gap-2">
          <input id="tag-input" className={fieldCls} value={text} placeholder={t('tags.placeholder')} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(text); setText(''); } }} onBlur={() => { if (text.trim()) { add(text); setText(''); } }} />
          <button type="button" className={secondaryBtn} onClick={() => { add(text); setText(''); }} aria-label={t('tags.add')}><Plus className="w-4 h-4" aria-hidden="true" /></button>
        </div>
      </div>
      {tags.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label={t('tags.chosen')}>
          {tags.map((tag) => (
            <li key={tag} className="inline-flex items-center gap-1 ps-3 pe-1 min-h-8 rounded-full bg-primary/10 text-primary text-[12.5px] font-medium">
              #{tag}
              <button type="button" className="h-7 w-7 grid place-items-center rounded-full hover:bg-primary/15" onClick={() => onChange(tags.filter((x) => x !== tag))} aria-label={t('tags.remove', { tag })}><XIcon className="w-3.5 h-3.5" aria-hidden="true" /></button>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={labelCls} htmlFor="tag-list">{t('tags.lists')}</label>
          <div className="flex gap-2">
            <select id="tag-list" className={fieldCls} value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">{lists.length ? t('tags.pickList') : t('tags.noLists')}</option>
              {lists.map((l) => <option key={l.name} value={l.name}>{l.name} ({l.tags.length})</option>)}
            </select>
            <button type="button" className={secondaryBtn} disabled={!chosen} onClick={() => add(chosen.tags)}>{t('tags.addList')}</button>
            <button type="button" className={secondaryBtn} disabled={!chosen} onClick={() => { persist(lists.filter((l) => l.name !== pick)); setPick(''); }} aria-label={t('tags.deleteList')}><Trash2 className="w-4 h-4" aria-hidden="true" /></button>
          </div>
        </div>
        <div>
          <label className={labelCls} htmlFor="tag-save">{t('tags.saveAs')}</label>
          <div className="flex gap-2">
            <input id="tag-save" className={fieldCls} value={name} maxLength={60} placeholder={t('tags.listName')} onChange={(e) => setName(e.target.value)} />
            <button type="button" className={secondaryBtn} disabled={!name.trim() || tags.length === 0} onClick={() => { persist([...lists.filter((l) => l.name.toLowerCase() !== name.trim().toLowerCase()), { name: name.trim(), tags }]); setName(''); }}><Save className="w-4 h-4" aria-hidden="true" />{t('tags.save')}</button>
          </div>
        </div>
      </div>
      {msg && <p role="alert" className={hintCls}>{msg}</p>}
    </div>
  );
}
