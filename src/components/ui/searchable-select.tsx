import { useMemo, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { fieldClass } from "./input";
import { cn } from "@/lib/utils";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "./command";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

export interface SearchableSelectOption {
  value: string;
  label: string;
  /** Extra searchable text besides the visible label. */
  keywords?: string[];
}

interface SearchableSelectProps {
  value: string;
  options: SearchableSelectOption[];
  onValueChange: (value: string) => void;
  "aria-label": string;
  placeholder?: string;
  searchPlaceholder: string;
  emptyText: string;
  id?: string;
  disabled?: boolean;
  className?: string;
}

/** Case-insensitive substring search; whitespace-separated terms must all match. */
export function filterSearchableOptions(
  options: SearchableSelectOption[],
  query: string,
): SearchableSelectOption[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return options;
  return options.filter((option) => {
    const haystack = [option.label, ...(option.keywords ?? [])]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/**
 * Compact searchable combobox built on the shared Popover + Command primitives.
 * It keeps the trigger's combobox semantics while filtering options by typed
 * keywords and gives the list keyboard navigation via cmdk.
 */
export function SearchableSelect({
  value,
  options,
  onValueChange,
  "aria-label": ariaLabel,
  placeholder,
  searchPlaceholder,
  emptyText,
  id,
  disabled,
  className,
}: SearchableSelectProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const filteredOptions = useMemo(
    () => filterSearchableOptions(options, search),
    [options, search],
  );
  const selectedLabel = options.find((option) => option.value === value)?.label;

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    setSearch("");
  };

  return (
    <Popover modal open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-label={ariaLabel}
          aria-expanded={open}
          disabled={disabled}
          className={cn(
            fieldClass,
            "flex h-control items-center justify-between gap-2 whitespace-nowrap text-start",
            open && "border-ring ring-[3px] ring-ring/20",
            className,
          )}
        >
          <span className={cn("truncate", !selectedLabel && "text-fg-3")}>
            {selectedLabel || placeholder}
          </span>
          <ChevronDown
            className="h-4 w-4 shrink-0 opacity-50"
            aria-hidden="true"
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={4}
        avoidCollisions
        collisionPadding={8}
        className="z-[1000] w-[var(--radix-popover-trigger-width)] min-w-56 border-border p-0"
      >
        <Command shouldFilter={false} label={searchPlaceholder}>
          <CommandInput
            value={search}
            onValueChange={setSearch}
            placeholder={searchPlaceholder}
          />
          <CommandList className="max-h-64">
            {filteredOptions.length === 0 ? (
              <div className="py-6 text-center text-sm text-fg-3">
                {emptyText}
              </div>
            ) : (
              <CommandGroup>
                {filteredOptions.map((option) => (
                  <CommandItem
                    key={option.value}
                    value={option.value}
                    keywords={option.keywords}
                    onSelect={() => {
                      onValueChange(option.value);
                      setOpen(false);
                      setSearch("");
                    }}
                  >
                    <Check
                      className={cn(
                        "h-4 w-4 shrink-0",
                        option.value === value ? "opacity-100" : "opacity-0",
                      )}
                    />
                    <span className="truncate">{option.label}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
