"use client";

import { Save, Trash2 } from "lucide-react";
import { useState } from "react";

import { QUICK_PICK_HEADING_CLASS } from "@/components/forms/form-classes";
import { HydratedForm } from "@/components/forms/hydrated-form";
import { Button } from "@/components/ui/button";
import { formatScheduleDate, nextScheduledDate } from "@/lib/systems/activity-schedule";
import { WEEKDAY_NAMES, WEEKDAY_SHORT_NAMES } from "@/lib/systems/feeding-schedule";

// Seven equal columns at every width so the week reads as one row on phones too.
function WeekdayPicker({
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

// One editor shape for every schedule: day picker, live next date, then the actions.
export function WeekdayScheduleForm({
  idPrefix,
  formLabel,
  daysLabel,
  multiple,
  initialWeekdays,
  todayKey,
  rule,
  saveLabel,
  removeLabel = "Remove schedule",
  onSave,
  onCancel,
  onRemove,
}: {
  idPrefix: string;
  formLabel: string;
  daysLabel: string;
  multiple: boolean;
  initialWeekdays: readonly number[];
  todayKey: string;
  rule?: string;
  saveLabel: string;
  removeLabel?: string;
  // Each returns an error message, or null when it succeeded.
  onSave: (weekdays: number[]) => Promise<string | null>;
  onCancel: () => void;
  onRemove?: () => Promise<string | null>;
}) {
  const [selected, setSelected] = useState<number[]>([...initialWeekdays]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nextKey = nextScheduledDate(selected, todayKey);

  const run = async (action: () => Promise<string | null>) => {
    setPending(true);
    const message = await action();
    setPending(false);
    setError(message);
  };

  return (
    <HydratedForm
      aria-label={formLabel}
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (selected.length > 0) void run(() => onSave(selected));
      }}
      noValidate
    >
      <p id={`${idPrefix}-days`} className={QUICK_PICK_HEADING_CLASS}>
        {daysLabel}
      </p>
      <WeekdayPicker
        name={`${idPrefix}-weekdays`}
        labelledBy={`${idPrefix}-days`}
        describedBy={`${idPrefix}-preview${rule ? ` ${idPrefix}-rule` : ""}`}
        multiple={multiple}
        value={selected}
        disabled={pending}
        onChange={(weekdays) => {
          setError(null);
          setSelected(weekdays);
        }}
      />
      <p id={`${idPrefix}-preview`} className="text-sm" aria-live="polite">
        {nextKey ? (
          <>
            Next: <span className="font-medium">{formatScheduleDate(nextKey, todayKey)}</span>
          </>
        ) : (
          <span className="text-muted-foreground">Pick {multiple ? "at least one day" : "a day"} to save.</span>
        )}
      </p>
      {rule && (
        <p id={`${idPrefix}-rule`} className="text-xs text-muted-foreground">
          {rule}
        </p>
      )}
      {error && (
        <p className="text-sm text-red-500" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending || selected.length === 0}>
          <Save aria-hidden="true" />
          {saveLabel}
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
        {onRemove && (
          <Button
            type="button"
            variant="ghost"
            className="sm:ml-auto"
            disabled={pending}
            onClick={() => void run(onRemove)}
          >
            <Trash2 aria-hidden="true" />
            {removeLabel}
          </Button>
        )}
      </div>
    </HydratedForm>
  );
}
