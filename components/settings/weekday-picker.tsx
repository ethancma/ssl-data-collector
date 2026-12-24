"use client";

import { WEEKDAY_NAMES, WEEKDAY_SHORT_NAMES } from "@/lib/systems/feeding-schedule";

// Seven equal columns at every width so the week reads as one row on phones too.
export function WeekdayPicker({
  name,
  labelledBy,
  describedBy,
  multiple,
  value,
  disabled,
  onChange,
}: {
  name: string;
  labelledBy: string;
  describedBy?: string;
  multiple: boolean;
  value: readonly number[];
  disabled?: boolean;
  onChange: (weekdays: number[]) => void;
}) {
  const toggle = (day: number, checked: boolean) => {
    if (!multiple) return onChange([day]);
    onChange(checked ? [...value, day].sort((a, b) => a - b) : value.filter((current) => current !== day));
  };

  return (
    <div
      role={multiple ? "group" : "radiogroup"}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      className="grid max-w-md grid-cols-7 gap-1"
    >
      {WEEKDAY_SHORT_NAMES.map((label, index) => {
        const day = index + 1;
        return (
          <label
            key={label}
            className="relative flex h-10 cursor-pointer items-center justify-center rounded-md border border-input text-sm font-medium has-[:checked]:border-foreground has-[:checked]:bg-foreground has-[:checked]:text-background has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-background has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50"
          >
            <input
              className="absolute inset-0 cursor-pointer appearance-none opacity-0 disabled:cursor-not-allowed"
              type={multiple ? "checkbox" : "radio"}
              name={name}
              value={day}
              aria-label={WEEKDAY_NAMES[index]}
              checked={value.includes(day)}
              disabled={disabled}
              onChange={(event) => toggle(day, event.target.checked)}
            />
            <span aria-hidden="true" className="pointer-events-none">
              {label}
            </span>
          </label>
        );
      })}
    </div>
  );
}
