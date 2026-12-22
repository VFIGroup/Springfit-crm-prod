import { CloseIcon } from "../../components/icons";
import { SearchField } from "../../components/SearchField";
import { Button } from "../../components/ui/Button";
import { Select } from "../../components/ui/Select";
import { cn } from "../../lib/cn";
import { focusRing } from "../../lib/styles";
import { describeRange } from "./leadFormat";
import { TimeRangeFilter } from "./TimeRangeFilter";
import { PersonFilter } from "./PersonFilter";
import { MultiFilter, describePicked, splitList } from "./MultiFilter";
import { brandColor } from "../distribution/distributionFormat";

function FilterChip({ label, value, onRemove }) {
  return (
    <span className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-surface pr-1 pl-3 text-[0.78125rem] shadow-xs motion-safe:animate-rise">
      <span className="text-muted">{label}:</span>
      <span className="font-semibold text-ink">{value}</span>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${label} filter`}
        className={cn(
          "flex size-6 cursor-pointer items-center justify-center rounded-full text-muted transition-colors hover:bg-page hover:text-ink",
          focusRing,
        )}
      >
        <CloseIcon size={13} />
      </button>
    </span>
  );
}

/**
 * Search, filters and the "active filters" chips.
 *
 * @param {object} filters   Current URL filters: { q, source, brand, type, status, owner, team, range }
 *                           (IVR call filters live on the IVR desk)
 * @param {(changes) => void} onChange
 * @param {object[]} owners  People for the Owner filter (only for people who assign leads)
 * @param {object[]} teams   Teams for the Team filter (only for region/all scopes)
 */
export function LeadFilters({
  filters,
  onChange,
  searchText,
  onSearchTextChange,
  searchRef,
  lookups,
  owners,
  teams,
}) {
  const config = lookups.config;
  const ownerName = (id) =>
    owners?.find((owner) => owner.id === id)?.name ?? "Selected person";
  const teamName = (id) =>
    teams?.find((team) => team.id === id)?.name ?? "Selected team";

  const chips = [
    filters.source && {
      key: "source",
      label: "Source",
      value: describePicked(splitList(filters.source), (key) => lookups.source(key).label),
    },
    filters.brand && {
      key: "brand",
      label: "Brand",
      value: describePicked(splitList(filters.brand), lookups.brand),
    },
    filters.type && {
      key: "type",
      label: "Type",
      value: config?.leadTypes?.find((type) => type.key === filters.type)?.label ?? (filters.type === 'hotel' ? 'Hotel' : 'Retail'),
    },
    filters.status && {
      key: "status",
      label: "Status",
      value: describePicked(splitList(filters.status), (key) => lookups.status(key).label),
    },
    filters.owner && {
      key: "owner",
      label: "Owner",
      value: ownerName(filters.owner),
    },
    filters.team && {
      key: "team",
      label: "Team",
      value: teamName(filters.team),
    },
    filters.range && {
      key: "range",
      label: "Received",
      value: describeRange(filters.range),
    },
    filters.q && { key: "q", label: "Search", value: `“${filters.q}”` },
  ].filter(Boolean);

  function clearAll() {
    onSearchTextChange("");
    onChange({
      q: "",
      source: "",
      brand: "",
      type: "",
      status: "",
      owner: "",
      team: "",
      range: "",
    });
  }

  // Compact controls: on wide screens all filters share one line (each takes an equal share and
  // truncates its text); on narrower screens they wrap.
  const renderOption = (option) => (
    <option key={option.value} value={option.value}>
      {option.label}
    </option>
  );
  const select = (key, label, options, allLabel, basis = "basis-36") => (
    <Select
      variant="filter"
      aria-label={label}
      value={filters[key] ?? ""}
      onChange={(event) => onChange({ [key]: event.target.value })}
      wrapperClassName={cn(
        "grow sm:grow-0 xl:min-w-0 xl:flex-1 xl:basis-0",
        basis,
      )}
      className={cn(
        "h-10 truncate pr-9 pl-3.5 text-[0.8125rem]",
        filters[key] && "border-focus/60 bg-lavender/40",
      )}
    >
      <option value="">{allLabel}</option>
      {options.map(renderOption)}
    </Select>
  );

  // Source, brand and status: tick one or several.
  const multi = (key, label, options, allLabel, basis = "basis-36") => (
    <MultiFilter
      label={label}
      value={filters[key] ?? ""}
      onChange={(value) => onChange({ [key]: value })}
      options={options}
      allLabel={allLabel}
      className={cn("grow sm:grow-0 xl:min-w-0 xl:flex-1 xl:basis-0", basis)}
    />
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 xl:flex-nowrap">
        <SearchField
          ref={searchRef}
          label="Search leads"
          placeholder="Name or full phone number"
          value={searchText}
          onChange={(event) => onSearchTextChange(event.target.value)}
          className="h-10 max-w-80 basis-64 gap-2 px-3.5 text-[0.8125rem] xl:max-w-none xl:min-w-0 xl:flex-[1.6] xl:basis-0 [&_input]:text-[0.8125rem]"
          endAdornment={
            <kbd className="hidden rounded-md border border-line bg-page px-1.5 py-0.5 font-sans text-[0.6875rem] font-semibold text-muted sm:inline">
              /
            </kbd>
          }
        />
        {multi(
          "source",
          "Filter by source",
          // IVR calls have their own desk: no "IVR" choice here (see LEAD_SOURCE_INFO).
          (config?.sources ?? [])
            .filter((source) => source.leadsFilter !== false)
            .map((source) => ({ value: source.key, label: source.label })),
          "All sources",
        )}
        {multi(
          "brand",
          "Filter by brand",
          (config?.brands ?? []).map((brand) => ({
            value: brand.key,
            label: brand.label,
            color: brandColor(brand.key),
          })),
          "All brands",
          "basis-40",
        )}
        {select(
          "type",
          "Filter by lead type",
          (config?.leadTypes ?? []).map((type) => ({ value: type.key, label: `${type.label} leads` })),
          "All types",
          "basis-32",
        )}
        {multi(
          "status",
          "Filter by status",
          (config?.statuses ?? [])
            .filter((status) => !status.retired)
            .map((status) => ({ value: status.key, label: status.label })),
          "All statuses",
        )}
        {owners && (
          <PersonFilter
            label="Filter by owner"
            value={filters.owner ?? ""}
            onChange={(owner) => onChange({ owner })}
            people={owners}
            grouped={!filters.team}
            allLabel={filters.team ? "Anyone in this team" : "Any owner"}
            className="grow basis-40 sm:grow-0 xl:min-w-0 xl:flex-1 xl:basis-0"
          />
        )}
        {teams &&
          select(
            "team",
            "Filter by team",
            teams.map((team) => ({
              value: team.id,
              label: team.region
                ? `${team.name} · ${team.region.name}`
                : team.name,
            })),
            "All teams",
            "basis-40",
          )}
        <TimeRangeFilter
          value={filters.range}
          onChange={(range) => onChange({ range })}
          className="grow basis-44 sm:grow-0 xl:min-w-0 xl:flex-1 xl:basis-0"
        />
      </div>

      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {chips.map((chip) => (
            <FilterChip
              key={chip.key}
              label={chip.label}
              value={chip.value}
              onRemove={() => {
                if (chip.key === "q") onSearchTextChange("");
                onChange({ [chip.key]: "" });
              }}
            />
          ))}
          <Button variant="ghost" size="sm" onClick={clearAll}>
            Clear all
          </Button>
        </div>
      )}
    </div>
  );
}
