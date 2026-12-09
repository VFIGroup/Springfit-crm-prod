import { CloseIcon } from "../../components/icons";
import { SearchField } from "../../components/SearchField";
import { Button } from "../../components/ui/Button";
import { Select } from "../../components/ui/Select";
import { cn } from "../../lib/cn";
import { focusRing } from "../../lib/styles";
import { RECEIVED_RANGES } from "./leadFormat";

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
 * @param {object} filters   Current URL filters: { q, source, brand, status, call, department, owner, team, range }
 *                           (call and department are IVR-only and shown once the source is IVR)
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
  const isIvr = filters.source === "ivr";
  const callResults = config?.ivr?.callResults ?? [];
  const departments = config?.ivr?.departments ?? [];
  const callLabel = (key) =>
    callResults.find((result) => result.key === key)?.label ?? key;

  const chips = [
    filters.source && {
      key: "source",
      label: "Source",
      value: lookups.source(filters.source).label,
    },
    filters.brand && {
      key: "brand",
      label: "Brand",
      value: lookups.brand(filters.brand),
    },
    filters.status && {
      key: "status",
      label: "Status",
      value: lookups.status(filters.status).label,
    },
    filters.call && {
      key: "call",
      label: "Call",
      value: callLabel(filters.call),
    },
    filters.department && {
      key: "department",
      label: "Department",
      value: filters.department,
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
      value: RECEIVED_RANGES.find((range) => range.key === filters.range)
        ?.label,
    },
    filters.q && { key: "q", label: "Search", value: `“${filters.q}”` },
  ].filter(Boolean);

  function clearAll() {
    onSearchTextChange("");
    onChange({
      q: "",
      source: "",
      brand: "",
      status: "",
      call: "",
      department: "",
      owner: "",
      team: "",
      range: "",
    });
  }

  // Compact controls: on wide screens all filters share one line (each takes an equal share and
  // truncates its text); on narrower screens they wrap.
  const select = (key, label, options, allLabel, basis = "basis-36") => (
    <Select
      variant="filter"
      aria-label={label}
      value={filters[key] ?? ""}
      onChange={(event) => {
        const value = event.target.value;
        // The call and department filters only apply to IVR leads.
        if (key === "source" && value !== "ivr")
          onChange({ source: value, call: "", department: "" });
        else onChange({ [key]: value });
      }}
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
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </Select>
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
        {select(
          "source",
          "Filter by source",
          (config?.sources ?? []).map((source) => ({
            value: source.key,
            label: source.label,
          })),
          "All sources",
        )}
        {isIvr &&
          select(
            "call",
            "Filter by call result",
            callResults.map((result) => ({
              value: result.key,
              label: result.label,
            })),
            "All calls",
          )}
        {isIvr &&
          select(
            "department",
            "Filter by department",
            departments.map((name) => ({ value: name, label: name })),
            "All departments",
          )}
        {select(
          "brand",
          "Filter by brand",
          (config?.brands ?? []).map((brand) => ({
            value: brand.key,
            label: brand.label,
          })),
          "All brands",
          "basis-40",
        )}
        {select(
          "status",
          "Filter by status",
          (config?.statuses ?? []).map((status) => ({
            value: status.key,
            label: status.label,
          })),
          "All statuses",
        )}
        {owners &&
          select(
            "owner",
            "Filter by owner",
            owners.map((owner) => ({
              value: owner.id,
              label: owner.isSelf ? `${owner.name} (you)` : owner.name,
            })),
            "Any owner",
            "basis-40",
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
        {select(
          "range",
          "Filter by date received",
          RECEIVED_RANGES.filter((range) => range.key).map((range) => ({
            value: range.key,
            label: range.label,
          })),
          "Any time",
        )}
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
                onChange(
                  chip.key === "source"
                    ? { source: "", call: "", department: "" }
                    : { [chip.key]: "" },
                );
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
