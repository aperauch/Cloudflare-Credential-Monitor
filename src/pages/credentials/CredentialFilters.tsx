import { useEffect, useRef, useState } from "react";
import { Button, DropdownMenu, InputGroup } from "@cloudflare/kumo";
import { FunnelSimpleIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import type { Scope } from "../../api/types";
import type { CredentialType } from "../../api/types";
import { STATUS_OPTIONS, typeOptions, type Filters, type View } from "./filtering";

interface Option {
  value: string;
  label: string;
}

function MultiFilter({
  label,
  groups,
  selected,
  onChange,
}: {
  label: string;
  groups: { label?: string; options: Option[] }[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  // Quick successive clicks happen before the URL (and `selected`) updates, so build on the latest choice.
  const latest = useRef(selected);
  latest.current = selected;
  const toggle = (value: string, checked: boolean) => {
    const current = latest.current;
    const next = checked ? [...new Set([...current, value])] : current.filter((v) => v !== value);
    latest.current = next;
    onChange(next);
  };
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        render={
          <Button variant="secondary" icon={FunnelSimpleIcon}>
            {selected.length ? `${label}: ${selected.length}` : label}
          </Button>
        }
      />
      <DropdownMenu.Content className="max-h-80 overflow-y-auto">
        {groups.map((group, i) => (
          <DropdownMenu.Group key={group.label ?? i}>
            {group.label && <DropdownMenu.Label>{group.label}</DropdownMenu.Label>}
            {group.options.map((option) => (
              <DropdownMenu.CheckboxItem
                key={option.value}
                checked={selected.includes(option.value)}
                onCheckedChange={(checked) => toggle(option.value, checked)}
                closeOnClick={false}
              >
                {option.label}
              </DropdownMenu.CheckboxItem>
            ))}
          </DropdownMenu.Group>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

interface FiltersProps {
  view: View;
  filters: Filters;
  scopes: Scope[];
  onChange: (next: Partial<Filters>) => void;
  onClear: () => void;
  /** The page's credential types; undefined on All credentials. */
  types?: CredentialType[];
}

export function CredentialFilters({ view, filters, scopes, onChange, onClear, types }: FiltersProps) {
  const [query, setQuery] = useState(filters.q);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => setQuery(filters.q), [filters.q]);

  useEffect(() => {
    if (query === filters.q) return;
    const id = window.setTimeout(() => onChange({ q: query }), 200);
    return () => window.clearTimeout(id);
  }, [query, filters.q, onChange]);

  // "/" focuses search unless focus is already in a text field (spec 5.1).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.key !== "/" || target.closest("input, textarea, [contenteditable]")) return;
      event.preventDefault();
      inputRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const accounts = scopes.filter((s) => s.kind === "account");
  const users = scopes.filter((s) => s.kind === "user");
  const option = (s: Scope) => ({ value: s.id, label: s.label ?? s.id });
  const active = Boolean(filters.q || filters.types.length || filters.scopes.length || filters.statuses.length);

  return (
    <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
      <InputGroup className="w-full md:max-w-sm">
        <InputGroup.Addon>
          <MagnifyingGlassIcon />
        </InputGroup.Addon>
        <InputGroup.Input
          ref={inputRef}
          type="search"
          aria-label="Search credentials"
          placeholder="Search name, ID, host, or owner"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setQuery("");
          }}
        />
      </InputGroup>
      <div className="flex flex-wrap items-center gap-2">
        {(types === undefined || types.length > 1) && (
          <MultiFilter label="Type" groups={[{ options: typeOptions(types) }]} selected={filters.types} onChange={(next) => onChange({ types: next })} />
        )}
        {scopes.length > 1 && (
          <MultiFilter
            label="Scope"
            groups={[
              ...(accounts.length ? [{ label: "Accounts", options: accounts.map(option) }] : []),
              ...(users.length ? [{ label: "Users", options: users.map(option) }] : []),
            ]}
            selected={filters.scopes}
            onChange={(selected) => onChange({ scopes: selected })}
          />
        )}
        {view === "all" && (
          <MultiFilter
            label="Status"
            groups={[{ options: STATUS_OPTIONS }]}
            selected={filters.statuses}
            onChange={(statuses) => onChange({ statuses })}
          />
        )}
        {active && (
          <Button variant="ghost" onClick={onClear}>
            Clear filters
          </Button>
        )}
      </div>
    </div>
  );
}
