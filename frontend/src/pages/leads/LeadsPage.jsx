import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import {
  useAssignees,
  useFutureSummary,
  useLeadSummary,
  useLeadUpdates,
  useLeads,
} from "../../api/leads";
import { queryKeys } from "../../api/keys";
import { useTeams } from "../../api/org";
import { useAuth } from "../../auth/useAuth";
import { AlertIcon, DownloadIcon, PlusIcon } from "../../components/icons";
import { LiveDot } from "../../components/LiveDot";
import { PageHeader } from "../../components/PageHeader";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { EmptyState } from "../../components/ui/EmptyState";
import { Pagination } from "../../components/ui/Pagination";
import { Select } from "../../components/ui/Select";
import { Spinner } from "../../components/ui/Spinner";
import { P } from "../../constants/permissions";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { useUrlParams } from "../../hooks/useUrlParams";
import { AddLeadDialog } from "./AddLeadDialog";
import { AssignLeadsDialog } from "./AssignLeadsDialog";
import { BulkActionBar } from "./BulkActionBar";
import { ExportLeadsDialog } from "./ExportLeadsDialog";
import { FutureLeadsView } from "./FutureLeadsView";
import { LeadDrawer } from "./LeadDrawer";
import { LeadFilters } from "./LeadFilters";
import { LeadViewTabs } from "./LeadViewTabs";
import { LeadsTable } from "./LeadsTable";
import { NewLeadsBanner } from "./NewLeadsBanner";
import { MissedIvrList } from "./MissedIvrList";
import { SearchField } from "../../components/SearchField";
import { DistributionButton } from "../distribution/DistributionEntry";
import {
  formatCount,
  formatDuration,
  minutesSince,
  rangeBounds,
  useLeadLookups,
  useNow,
} from "./leadFormat";

const PAGE_SIZES = [25, 50, 100];
const FILTER_KEYS = [
  "q",
  "source",
  "brand",
  "type",
  "status",
  "owner",
  "team",
  "range",
];
const FLASH_MS = 3000;
const NO_SELECTION = new Set();

const VIEW_INFO = {
  all: {
    label: "All leads",
    hint: "Every lead you can see",
    empty:
      "Leads from Meta, Google and the website appear here as they arrive, and IVR calls once the IVR desk hands them over.",
  },
  mine: {
    label: "My leads",
    hint: "Leads assigned to you",
    empty: "Leads assigned to you will appear here.",
  },
  unassigned: {
    label: "Unassigned",
    hint: "Waiting for an owner, oldest first",
    empty: "Everything is assigned. New leads will land here first.",
  },
  future: {
    label: "Future",
    hint: "Buying later: soonest callback first",
    empty: "No future leads.",
  },
  followups: {
    label: "Follow-ups",
    hint: "Callbacks due today or overdue, most overdue first",
    empty:
      "No callbacks due. Leads set to Follow up or Future show up here on their callback date.",
  },
  new: {
    label: "Fresh",
    hint: "Not worked yet",
    empty: "No fresh leads right now.",
  },
  reenquired: {
    label: "Re-enquired",
    hint: "Enquired again in the last 7 days",
    empty: "Nobody has enquired again recently.",
  },
  missed_ivr: {
    label: "Missed IVR",
    hint: "Missed calls to your brand’s IVR. Pick one up to make it your lead",
    empty: "No missed calls waiting.",
  },
  history: {
    label: "History",
    hint: "Older leads from before the CRM went live",
    empty:
      "Older leads imported from Meta appear here. They move to the active list when the person enquires again or the lead is given to someone.",
  },
};

/** Which view tabs this person gets, and which one opens by default. */
function useViews({ missedIvr = false } = {}) {
  const { can, user } = useAuth();
  const ownScope = (user.role?.scope ?? "own") === "own";
  const keys = [
    !ownScope && "all",
    // Only for people who work leads themselves (in a team); a Super Admin has no leads of their own.
    can(P.LEAD_UPDATE) && (ownScope || user.team) && "mine",
    can(P.LEAD_ASSIGN) && "unassigned",
    "followups",
    "new",
    "reenquired",
    "future",
    // Missed calls of the person's brand team (only for people in a brand team).
    missedIvr && can(P.LEAD_UPDATE) && "missed_ivr",
    // History leads are never someone's own (giving one to a person makes it active).
    !ownScope && "history",
  ].filter(Boolean);
  return {
    views: keys.map((key) => ({ key, ...VIEW_INFO[key] })),
    defaultView: ownScope ? "mine" : "all",
  };
}

/** Filters live in the URL so refresh, Back and shared links keep them. */
function useLeadFilters(defaultView) {
  const [params, update] = useUrlParams({ keepPage: ["lead", "size"] });
  const view = params.get("view") || defaultView;
  const filters = {
    view,
    q: params.get("q") ?? "",
    source: params.get("source") ?? "",
    brand: params.get("brand") ?? "",
    type: params.get("type") ?? "",
    status: params.get("status") ?? "",
    owner: params.get("owner") ?? "",
    team: params.get("team") ?? "",
    range: params.get("range") ?? "",
    sort: params.get("sort") || (view === "unassigned" ? "oldest" : "newest"),
    page: Math.max(1, Number(params.get("page")) || 1),
    size: PAGE_SIZES.includes(Number(params.get("size")))
      ? Number(params.get("size"))
      : PAGE_SIZES[0],
  };
  return { filters, openLeadId: params.get("lead"), update };
}

/** URL filters -> API query (also used for live updates and export). */
function apiFiltersFrom(filters) {
  // Rounded to the minute: rolling ranges ("last 6 hours") would otherwise change the query
  // (and refetch) on every render.
  const minute = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  const { from, to } = rangeBounds(filters.range, minute);
  return {
    view: filters.view,
    search: filters.q || undefined,
    source: filters.source || undefined,
    brand: filters.brand || undefined,
    leadType: filters.type || undefined,
    status: filters.status || undefined,
    ownerId: filters.owner || undefined,
    teamId: filters.team || undefined,
    from: from?.toISOString(),
    to: to?.toISOString(),
    sort: filters.sort,
  };
}

function WaitingLine({ summary, canAssign, now }) {
  const waiting = summary?.waiting;
  if (!waiting) return <span>&nbsp;</span>;
  if (waiting.count === 0) {
    return (
      <span className="inline-flex items-center gap-2">
        <LiveDot />
        {canAssign ? "Every new lead has an owner" : "You’re all caught up"}
      </span>
    );
  }
  const oldest = waiting.oldestReceivedAt
    ? formatDuration(minutesSince(waiting.oldestReceivedAt, now))
    : null;
  return (
    <span className="inline-flex items-center gap-2">
      <span className="relative flex size-2">
        <span className="absolute inset-0 rounded-full bg-peach-ink motion-safe:animate-ping-soft" />
        <span className="relative size-2 rounded-full bg-peach-ink" />
      </span>
      <span>
        <strong className="font-semibold text-ink">
          {formatCount(waiting.count, waiting.capped)}
        </strong>{" "}
        {canAssign ? "waiting for an owner" : "new leads to call"}
        {oldest && ` · oldest ${oldest}`}
      </span>
    </span>
  );
}

export function LeadsPage() {
  const { can, user } = useAuth();
  const queryClient = useQueryClient();
  const lookups = useLeadLookups();
  const now = useNow();
  // Tab counts follow the team / person picked, like the list below them. (Read from the URL
  // here: the filters below need the summary to pick the default view.)
  const [searchParams] = useSearchParams();
  const summary = useLeadSummary({
    teamId: searchParams.get("team") || undefined,
    ownerId: searchParams.get("owner") || undefined,
  });
  const { views, defaultView } = useViews({
    missedIvr: summary.data?.missedIvr != null,
  });
  const { filters, openLeadId, update } = useLeadFilters(defaultView);
  const missedView = filters.view === "missed_ivr";

  const canAssign = can(P.LEAD_ASSIGN);
  const canExport = can(P.LEAD_EXPORT);
  const scope = user.role?.scope ?? "own";

  // ---- Search box: types freely, updates the URL once the user pauses ----
  const searchRef = useRef(null);
  const [searchText, setSearchText] = useState(filters.q);
  const debouncedSearch = useDebouncedValue(searchText.trim(), 350);
  useEffect(() => {
    if (debouncedSearch !== filters.q) update({ q: debouncedSearch });
  }, [debouncedSearch]); // eslint-disable-line react-hooks/exhaustive-deps
  // The URL changed from elsewhere (the top bar's search, Back): show that text in the box.
  useEffect(() => {
    if (filters.q !== debouncedSearch) setSearchText(filters.q);
  }, [filters.q]); // eslint-disable-line react-hooks/exhaustive-deps

  // "/" jumps to search, unless typing somewhere or a dialog is open.
  useEffect(() => {
    function onKeyDown(event) {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey)
        return;
      const target = event.target;
      if (target.closest?.('input, textarea, select, [contenteditable="true"]'))
        return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      searchRef.current?.focus();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // ---- Data ----
  // A new object each render is fine: React Query compares query keys by value.
  const apiFilters = apiFiltersFrom(filters);
  const listQuery = useLeads(
    {
      ...apiFilters,
      page: filters.page,
      limit: filters.size,
    },
    { enabled: !missedView },
  );
  // History has no "new leads arrived" banner: imported leads are old, not new arrivals.
  const updates = useLeadUpdates(
    apiFilters,
    filters.view === "history" || missedView
      ? null
      : listQuery.data?.serverTime,
  );
  const owners = useAssignees("", { enabled: canAssign });
  const teams = useTeams();

  const { leads = [], pagination } = listQuery.data ?? {};
  const updating =
    listQuery.isFetching && !listQuery.isPending && listQuery.isPlaceholderData;
  const hasFilters = FILTER_KEYS.some((key) => filters[key]);
  const isFuture = filters.view === "future";
  // These views are always ordered by callback date (the server ignores the sort).
  const dateSorted = isFuture || filters.view === "followups";
  const futureSummary = useFutureSummary(apiFilters, { enabled: isFuture });

  // Owner filter: on a team, only that team's people; on All teams, everyone (grouped by team).
  const ownerOptions = useMemo(() => {
    if (!canAssign) return null;
    const people = owners.data?.users ?? [];
    return filters.team
      ? people.filter((person) => person.team?.id === filters.team)
      : people;
  }, [canAssign, owners.data, filters.team]);

  // Team and owner never contradict: picking a team drops an owner who isn't in it, and picking
  // an owner selects their team (so the sidebar highlights them, as when picked there).
  const updateFilters = (changes) => {
    const people = owners.data?.users ?? [];
    if (changes.team && filters.owner && !("owner" in changes)) {
      const owner = people.find((person) => person.id === filters.owner);
      if (owner && owner.team?.id !== changes.team)
        return update({ ...changes, owner: "" });
    }
    if (changes.owner && !("team" in changes) && teamOptions) {
      const owner = people.find((person) => person.id === changes.owner);
      const teamId = owner?.team?.id;
      if (teamId && teamId !== filters.team && teamOptions.some((team) => team.id === teamId))
        return update({ ...changes, team: teamId });
    }
    return update(changes);
  };

  const teamOptions = useMemo(() => {
    if (scope === "all") return teams.data ?? [];
    if (scope === "region")
      return (teams.data ?? []).filter(
        (team) => team.region?.id === user.region?.id,
      );
    return null;
  }, [scope, teams.data, user.region?.id]);

  // ---- Selection: belongs to the list it was made on, so another page or filter starts empty ----
  const listKey = JSON.stringify([apiFilters, filters.page, filters.size]);
  const [selection, setSelection] = useState({
    key: listKey,
    ids: NO_SELECTION,
  });
  const selectedIds = selection.key === listKey ? selection.ids : NO_SELECTION;

  const toggle = useCallback(
    (id) =>
      setSelection((current) => {
        const next = new Set(
          current.key === listKey ? current.ids : NO_SELECTION,
        );
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return { key: listKey, ids: next };
      }),
    [listKey],
  );
  const toggleAll = useCallback(
    (ids, select) =>
      setSelection({ key: listKey, ids: select ? new Set(ids) : NO_SELECTION }),
    [listKey],
  );
  const clearSelection = useCallback(
    () => setSelection({ key: listKey, ids: NO_SELECTION }),
    [listKey],
  );
  const selectedLeads = leads.filter((lead) => selectedIds.has(lead.id));

  // ---- Live updates: "3 new leads arrived · Show" ----
  const [freshSince, setFreshSince] = useState(null);
  useEffect(() => {
    if (!freshSince) return undefined;
    const timer = setTimeout(() => setFreshSince(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [freshSince]);

  function showNewLeads() {
    setFreshSince(new Date(listQuery.data.serverTime));
    // New leads are at the top only when sorted newest first.
    update(
      filters.sort === "oldest" ? { page: "", sort: "newest" } : { page: "" },
    );
    queryClient.invalidateQueries({ queryKey: queryKeys.leads });
  }

  // ---- Dialogs ----
  const [dialog, setDialog] = useState(null); // { type: 'add' } | { type: 'assign', leads } | { type: 'export', leadIds? }

  function clearFilters() {
    setSearchText("");
    update(Object.fromEntries(FILTER_KEYS.map((key) => [key, ""])));
  }

  const viewLabel = VIEW_INFO[filters.view]?.label ?? "All leads";

  return (
    // On desktop the page is exactly the screen height and only the table scrolls (see AppLayout).
    <div
      data-layout="fill"
      className="flex flex-col gap-5 lg:min-h-0 lg:flex-1"
    >
      <PageHeader
        title="Leads"
        eyebrow={
          <WaitingLine summary={summary.data} canAssign={canAssign} now={now} />
        }
        actions={
          <>
            {can(P.LEAD_DISTRIBUTION_MANAGE) && <DistributionButton />}
            {canExport && (
              <Button
                variant="secondary"
                className="gap-2"
                onClick={() => setDialog({ type: "export" })}
              >
                <DownloadIcon size={18} />
                Export
              </Button>
            )}
            {can(P.LEAD_CREATE) && (
              <Button
                className="gap-2"
                onClick={() => setDialog({ type: "add" })}
              >
                <PlusIcon size={18} />
                Add lead
              </Button>
            )}
          </>
        }
      />

      {/* Managers browse by team → person under Leads in the sidebar (TeamsNav). */}
      <div className="flex gap-4 lg:min-h-0 lg:flex-1">
      <Card className="min-w-0 flex-1 gap-4 px-0 pt-4 pb-3 lg:min-h-0">
        <div className="flex flex-col gap-4 px-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <LeadViewTabs
              views={views}
              value={filters.view}
              counts={
                summary.data && {
                  ...summary.data.views,
                  missed_ivr: { count: summary.data.missedIvr ?? 0 },
                }
              }
              onChange={(view) =>
                update({ view: view === defaultView ? "" : view, sort: "" })
              }
            />
            <div className="flex items-center gap-3">
              {updating && <Spinner size={18} className="text-accent-ink" />}
              {missedView ? (
                <span className="text-[0.8125rem] font-medium text-muted">
                  Latest call first
                </span>
              ) : dateSorted ? (
                <span className="text-[0.8125rem] font-medium text-muted">
                  Soonest callback first
                </span>
              ) : (
                <Select
                  variant="filter"
                  aria-label="Sort"
                  value={filters.sort}
                  onChange={(event) => update({ sort: event.target.value })}
                  wrapperClassName="w-40"
                >
                  <option value="newest">Newest first</option>
                  <option value="oldest">Oldest first</option>
                </Select>
              )}
            </div>
          </div>

          {missedView ? (
            <SearchField
              ref={searchRef}
              label="Search missed calls"
              placeholder="Full phone number or name"
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              // In this column layout the shared flex-basis would set the height, not the width.
              className="h-10 w-full max-w-sm grow-0 basis-auto gap-2 px-3.5 [&_input]:text-[0.8125rem]"
            />
          ) : (
          <LeadFilters
            filters={filters}
            onChange={updateFilters}
            searchText={searchText}
            onSearchTextChange={setSearchText}
            searchRef={searchRef}
            lookups={lookups}
            owners={ownerOptions}
            teams={teamOptions}
          />
          )}
        </div>

        <NewLeadsBanner
          count={updates.data?.count}
          capped={updates.data?.capped}
          onShow={showNewLeads}
        />

        {missedView ? (
          <MissedIvrList
            page={filters.page}
            size={filters.size}
            search={filters.q}
            now={now}
            onPage={(page) => update({ page })}
            onPicked={(lead) =>
              update({
                view: defaultView === "mine" ? "" : "mine",
                lead: lead.id,
                q: "",
              })
            }
          />
        ) : listQuery.isError ? (
          <EmptyState
            icon={AlertIcon}
            tone="rose"
            title="Couldn't load leads"
            description={listQuery.error.message}
            action={
              <Button variant="secondary" onClick={() => listQuery.refetch()}>
                Try again
              </Button>
            }
          />
        ) : isFuture ? (
          <FutureLeadsView
            leads={leads}
            isPending={listQuery.isPending || lookups.isPending}
            summary={futureSummary.data}
            lookups={lookups}
            now={now}
            onOpen={(lead) => update({ lead: lead.id })}
            activeId={openLeadId}
            firstSerial={(filters.page - 1) * filters.size + 1}
            brandFilter={filters.brand}
            onBrand={(brand) => update({ brand })}
            hasFilters={hasFilters}
            onClearFilters={clearFilters}
          />
        ) : (
          <LeadsTable
            leads={leads}
            isPending={listQuery.isPending || lookups.isPending}
            updating={updating}
            lookups={lookups}
            now={now}
            selectable={canAssign}
            selectedIds={selectedIds}
            onToggle={toggle}
            onToggleAll={toggleAll}
            onOpen={(lead) => update({ lead: lead.id })}
            canAssign={canAssign}
            onAssign={(lead) => setDialog({ type: "assign", leads: [lead] })}
            freshSince={freshSince}
            activeId={openLeadId}
            hasFilters={hasFilters}
            onClearFilters={clearFilters}
            emptyHint={VIEW_INFO[filters.view]?.empty}
            // A search in All also finds History leads: tag them there.
            markHistory={filters.view !== "history"}
            firstSerial={(filters.page - 1) * filters.size + 1}
          />
        )}

        {!missedView && pagination && pagination.total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-soft px-5 pt-3">
            <div className="min-w-0 flex-1">
              <Pagination
                {...pagination}
                itemLabel={
                  pagination.totalIsCapped
                    ? "leads (10,000+ match, narrow the filters)"
                    : pagination.total === 1
                      ? "lead"
                      : "leads"
                }
                onPageChange={(page) =>
                  update({ page: page > 1 ? String(page) : "" })
                }
              />
            </div>
            <Select
              variant="filter"
              aria-label="Rows per page"
              value={String(filters.size)}
              onChange={(event) =>
                update({
                  size:
                    event.target.value === String(PAGE_SIZES[0])
                      ? ""
                      : event.target.value,
                  page: "",
                })
              }
              wrapperClassName="w-32"
              className="h-9 text-[0.8125rem]"
            >
              {PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size} per page
                </option>
              ))}
            </Select>
          </div>
        )}
      </Card>
      </div>

      <BulkActionBar
        count={selectedIds.size}
        onAssign={
          canAssign
            ? () => setDialog({ type: "assign", leads: selectedLeads })
            : null
        }
        onClear={clearSelection}
      />

      {openLeadId && (
        <LeadDrawer
          key={openLeadId}
          leadId={openLeadId}
          lookups={lookups}
          onClose={() => update({ lead: "" })}
          onAssign={(lead) => setDialog({ type: "assign", leads: [lead] })}
        />
      )}

      {dialog?.type === "add" && (
        <AddLeadDialog
          lookups={lookups}
          onClose={() => setDialog(null)}
          onOpenLead={(id) => update({ lead: id })}
        />
      )}
      {dialog?.type === "assign" && (
        <AssignLeadsDialog
          leads={dialog.leads}
          onClose={() => setDialog(null)}
          onDone={clearSelection}
        />
      )}
      {dialog?.type === "export" && (
        <ExportLeadsDialog
          filters={apiFilters}
          leadIds={dialog.leadIds}
          total={
            pagination
              ? { count: pagination.total, capped: pagination.totalIsCapped }
              : undefined
          }
          summary={
            hasFilters
              ? `Everything in “${viewLabel}” matching your filters`
              : `Everything in “${viewLabel}”`
          }
          maxRows={lookups.config?.limits.exportRows}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
