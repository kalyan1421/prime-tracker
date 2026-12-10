import { Fragment } from 'react';
import { Avatar, Checkbox, Chip, Tooltip } from '@heroui/react';
import { FiArrowDown, FiArrowUp, FiChevronDown, FiChevronRight, FiPhoneCall } from 'react-icons/fi';
import { fmtDate } from '../utils/fmt';
import { followUpDays, type LeadSort, type LeadSortKey } from '../utils/leadSort';
import { useCollapsibleGroups } from '../hooks/useCollapsibleGroups';
import { campaignTags, leadSources, mainPlusCount } from '../utils/leadTags';

/**
 * The spreadsheet view, added ALONGSIDE the card list rather than replacing it
 * (client, 2026-09-21). Columns mirror the monday board the team is moving off:
 * Name · Team · Source · VIA · Date · Follow-up · Contact · Status · Building/Unit · Calls.
 *
 * Grouped by project and collapsible, reusing the shared hook rather than a local
 * open/closed map — the same pattern the other long lists on this project settled on.
 */

export interface LeadsGridProps {
  leads: any[];
  statusToken: Record<string, { bg: string; text: string; dot: string }>;
  statusLabels: Record<string, string>;
  sourceLabels: Record<string, string>;
  viaLabels: Record<string, string>;
  selectedId?: string;
  onSelect: (lead: any) => void;
  /** The page owns sorting (it sorts before paginating); the grid only shows and requests it. */
  sort?: LeadSort;
  onSort?: (key: LeadSortKey) => void;
  /** Select mode for bulk tagging: when given, each row gets a checkbox and a click picks it. */
  pickedIds?: Set<string>;
  onTogglePicked?: (id: string) => void;
}

const TH = 'px-2 py-1.5 text-left text-[11px] font-semibold text-gray-600 whitespace-nowrap';
// Sortable headers put the padding on the button inside, so the whole cell is the hit area.
const TH_SORTABLE = 'text-left text-[11px] font-semibold text-gray-600 whitespace-nowrap';
const TD = 'px-2 py-1.5 text-xs text-gray-700 whitespace-nowrap';

/** Column → sort field. VIA and Contact are deliberately absent: neither has a useful order. */
const COLUMNS: { label: string; sortKey?: LeadSortKey; align?: 'right' }[] = [
  { label: 'Name', sortKey: 'name' },
  { label: 'Team', sortKey: 'team' },
  { label: 'Source', sortKey: 'source' },
  { label: 'VIA' },
  { label: 'Added', sortKey: 'added' },
  { label: 'Follow-up', sortKey: 'followUp' },
  { label: 'Contact' },
  { label: 'Status', sortKey: 'status' },
  { label: 'Building / Unit', sortKey: 'unit' },
  { label: 'Campaign', sortKey: 'campaign' },
  { label: 'Calls', sortKey: 'calls', align: 'right' },
];

export function LeadsGrid({
  leads, statusToken, statusLabels, sourceLabels, viaLabels, selectedId, onSelect, sort, onSort,
  pickedIds, onTogglePicked,
}: LeadsGridProps) {
  const picking = !!pickedIds && !!onTogglePicked;
  // Group by project — the client's board is one board per project, and an ungrouped
  // 600-row sheet is the flat-list problem this codebase has already fixed once.
  const groups = leads.reduce((acc: Record<string, any[]>, l: any) => {
    const key = l.project?.name ?? 'No project';
    (acc[key] ||= []).push(l);
    return acc;
  }, {});
  const groupNames = Object.keys(groups).sort();
  // The shared hook takes reset-deps and answers per key against a caller-supplied
  // default, so groups reopen when the filtered set changes rather than staying
  // collapsed around rows that are no longer there.
  const { isExpanded, toggle } = useCollapsibleGroups([leads.length, groupNames.join('|')]);

  return (
    <div className="overflow-x-auto border border-gray-200 rounded-lg bg-white">
      <table className="w-full border-collapse">
        <thead className="bg-gray-50 border-b border-gray-200">
          <tr>
            {picking && <th className={`${TH} w-8`}><span className="sr-only">Select</span></th>}
            {COLUMNS.map((col) => {
              const active = !!col.sortKey && sort?.key === col.sortKey;
              const right = col.align === 'right' ? 'text-right' : '';
              if (!col.sortKey || !onSort) {
                return <th key={col.label} className={`${TH} ${right}`}>{col.label}</th>;
              }
              return (
                <th
                  key={col.label}
                  className={`${TH_SORTABLE} ${right}`}
                  aria-sort={active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                >
                  <button
                    type="button"
                    onClick={() => onSort(col.sortKey!)}
                    className={`inline-flex items-center gap-1 px-2 py-1.5 w-full hover:text-gray-900 hover:bg-gray-100 ${
                      col.align === 'right' ? 'justify-end' : ''
                    } ${active ? 'text-gray-900' : ''}`}
                    title={`Sort by ${col.label}`}
                  >
                    {col.label}
                    {active && (sort!.dir === 'asc'
                      ? <FiArrowUp className="w-3 h-3" aria-hidden="true" />
                      : <FiArrowDown className="w-3 h-3" aria-hidden="true" />)}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {groupNames.map((name) => (
            <Fragment key={name}>
              <tr
                className="bg-gray-50/70 border-y border-gray-200 cursor-pointer hover:bg-gray-100"
                onClick={() => toggle(name, isExpanded(name, true))}
              >
                <td colSpan={COLUMNS.length + (picking ? 1 : 0)} className="px-2 py-1.5">
                  <span className="flex items-center gap-1.5 text-[11px] font-semibold text-gray-700">
                    {isExpanded(name, true)
                      ? <FiChevronDown className="w-3 h-3" aria-hidden="true" />
                      : <FiChevronRight className="w-3 h-3" aria-hidden="true" />}
                    {name}
                    <span className="text-gray-500 tabular-nums">({groups[name].length})</span>
                  </span>
                </td>
              </tr>
              {isExpanded(name, true) && groups[name].map((lead: any) => {
                const t = statusToken[lead.status] ?? statusToken.NEW;
                const fu = followUpDays(lead);
                return (
                  <tr
                    key={lead.id}
                    onClick={() => (picking ? onTogglePicked!(lead.id) : onSelect(lead))}
                    className={`border-b border-gray-100 cursor-pointer hover:bg-blue-50/40 ${
                      (picking ? pickedIds!.has(lead.id) : selectedId === lead.id) ? 'bg-blue-50' : ''
                    }`}
                  >
                    {picking && (
                      <td className={`${TD} w-8`} onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          size="sm"
                          isSelected={pickedIds!.has(lead.id)}
                          onValueChange={() => onTogglePicked!(lead.id)}
                          aria-label={`Select ${lead.name || 'unnamed lead'}`}
                        />
                      </td>
                    )}
                    {/* Truncated cells carry the full value as a title (UI audit, 8 Dec 2026):
                        a long name, email or campaign was cut with no way to read it. */}
                    <td className={`${TD} font-medium text-gray-900 max-w-[14rem] truncate`} title={lead.name || undefined}>
                      {lead.name || <span className="italic text-gray-500 font-normal">Unnamed</span>}
                    </td>
                    <td className={TD}>
                      {lead.assignedUser ? (
                        <Tooltip content={lead.assignedUser.name}>
                          <Avatar
                            size="sm" name={lead.assignedUser.name} src={lead.assignedUser.avatarUrl}
                            className="w-5 h-5 text-[11px]"
                          />
                        </Tooltip>
                      ) : <span className="text-gray-500">—</span>}
                    </td>
                    {(() => {
                      // Main source, and how many others the lead is tagged with.
                      const names = leadSources(lead).map((src) => (src === 'OTHER' && lead.sourceOther ? lead.sourceOther : sourceLabels[src] || src));
                      const { main, more } = mainPlusCount(names);
                      return (
                        <td className={TD} title={more ? names.join(', ') : undefined}>
                          {main}{more > 0 && <span className="text-gray-500 tabular-nums"> +{more}</span>}
                        </td>
                      );
                    })()}
                    <td className={TD}>
                      {lead.via
                        ? <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[11px] font-medium">
                            {viaLabels[lead.via] || String(lead.via).replace(/_/g, ' ')}
                          </span>
                        : <span className="text-gray-500">—</span>}
                    </td>
                    <td className={`${TD} tabular-nums`}>{fmtDate(lead.createdAt)}</td>
                    <td className={`${TD} tabular-nums`}>
                      {fu == null ? <span className="text-gray-500">—</span> : (
                        <span className={
                          fu < 0 ? 'text-rose-700 font-medium'
                            : fu === 0 ? 'text-amber-700 font-medium' : 'text-gray-700'
                        }>
                          {fu < 0 ? `${Math.abs(fu)}d late` : fu === 0 ? 'Today' : fmtDate(lead.followUpDate)}
                        </span>
                      )}
                    </td>
                    <td
                      className={`${TD} max-w-[12rem] truncate`}
                      title={[lead.phone, lead.email].filter(Boolean).join(' · ') || undefined}
                    >
                      {lead.phone || lead.email || <span className="text-gray-500">—</span>}
                    </td>
                    <td className={TD}>
                      <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium ${t.bg} ${t.text}`}>
                        <span className={`inline-block w-1.5 h-1.5 rounded-full ${t.dot}`} aria-hidden="true" />
                        {statusLabels[lead.status] || String(lead.status).replace('_', ' ')}
                      </span>
                    </td>
                    <td
                      className={`${TD} max-w-[12rem] truncate`}
                      title={lead.unit ? `Unit ${lead.unit.unitNumber}` : lead.building?.name || undefined}
                    >
                      {lead.unit ? `Unit ${lead.unit.unitNumber}`
                        : lead.building ? lead.building.name
                        : <span className="text-gray-500">—</span>}
                    </td>
                    {(() => {
                      const names = campaignTags(lead).map((tg) => tg.campaign?.name).filter(Boolean) as string[];
                      const { main, more } = mainPlusCount(names);
                      return (
                        <td className={`${TD} max-w-[12rem]`} title={names.join(', ') || undefined}>
                          {main ? (
                            <span className="inline-flex items-center gap-1 max-w-full">
                              {/* min-w-0: HeroUI's chip base is min-w-min, and a min-width beats
                                  max-width, so without it the 9rem cap did nothing and long
                                  names ran into the Calls column. */}
                              <Chip size="sm" variant="flat" color="warning" classNames={{ base: 'max-w-[9rem] min-w-0', content: 'truncate' }}>{main}</Chip>
                              {more > 0 && <span className="text-[11px] text-gray-600 tabular-nums">+{more}</span>}
                            </span>
                          ) : <span className="text-gray-500">—</span>}
                        </td>
                      );
                    })()}
                    <td className={`${TD} text-right`}>
                      {lead.callCount > 0 ? (
                        <Tooltip content={lead.lastCall
                          ? `Last ${fmtDate(lead.lastCall.occurredAt)}${lead.lastCall.note ? `: ${lead.lastCall.note}` : ''}`
                          : ''}>
                          <span className="inline-flex items-center gap-1 tabular-nums text-gray-700">
                            <FiPhoneCall className="w-3 h-3" aria-hidden="true" />{lead.callCount}
                          </span>
                        </Tooltip>
                      ) : <span className="text-gray-500">—</span>}
                    </td>
                  </tr>
                );
              })}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
