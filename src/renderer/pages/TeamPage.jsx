import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import PageHeader from '@/components/PageHeader.jsx';
import { teamCall, useTeamSummary } from '@/lib/useTeam.js';
import { badgeText } from '@/lib/teamUi.mjs';
import TeamExplainer from '@/components/team/TeamExplainer.jsx';
import InboxView from '@/components/team/InboxView.jsx';
import ConversationsTab from '@/components/team/ConversationsTab.jsx';
import TasksView from '@/components/team/TasksView.jsx';
import AnnouncementsView from '@/components/team/AnnouncementsView.jsx';
import SearchView from '@/components/team/SearchView.jsx';

const TABS = ['inbox', 'channels', 'direct', 'tasks', 'announcements', 'search'];

export default function TeamPage() {
  const { t } = useTranslation('team');
  const sum = useTeamSummary(true);
  const [params, setParams] = useSearchParams();
  const tab = TABS.includes(params.get('tab')) ? params.get('tab') : 'inbox';
  const [people, setPeople] = useState([]);
  const ok = sum && sum.state === 'ok';
  useEffect(() => { if (ok) teamCall('directory', {}).then(setPeople).catch(() => {}); }, [ok]);

  const badge = { inbox: sum ? sum.unread.inbox : 0, direct: sum ? sum.unread.direct : 0, channels: sum ? sum.unread.channels : 0 };
  return (
    <div>
      <PageHeader eyebrow={t('page.eyebrow')} title={t('page.title')} description={t('page.description')} />
      {!sum && <p className="text-sm text-muted-foreground">{t('page.loading')}</p>}
      {sum && !ok && <TeamExplainer state={sum.state === 'unavailable' ? 'inactive' : sum.state} />}
      {ok && (
        <>
          <div role="tablist" aria-label={t('page.title')} className="-mx-1 mb-4 flex gap-1 overflow-x-auto border-b border-border px-1">
            {TABS.map((id) => (
              <button key={id} role="tab" type="button" aria-selected={tab === id} onClick={() => setParams({ tab: id })} className={`relative -mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-2.5 text-[13.5px] font-medium transition-colors ${tab === id ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
                {t(`tabs.${id}`)}
                {badge[id] > 0 && <span className="min-w-[1.25rem] rounded-full bg-primary px-1.5 text-center text-[10px] font-bold leading-5 text-primary-foreground">{badgeText(badge[id])}</span>}
              </button>
            ))}
          </div>
          {tab === 'inbox' && <InboxView summary={sum} />}
          {tab === 'channels' && <ConversationsTab kind="channel" summary={sum} people={people} />}
          {tab === 'direct' && <ConversationsTab kind="direct" summary={sum} people={people} />}
          {tab === 'tasks' && <TasksView summary={sum} people={people} />}
          {tab === 'announcements' && <AnnouncementsView summary={sum} people={people} />}
          {tab === 'search' && <SearchView people={people} />}
        </>
      )}
    </div>
  );
}
