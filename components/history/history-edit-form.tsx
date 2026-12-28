"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";

import { nativePickerClassName } from "@/components/forms/date-time-fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  ARM_CURLING_PERCENTAGES,
  CHECK_TYPES,
  CONSUMPTION_STATUSES,
  HEALTH_ISSUE_LABELS,
  HEALTH_ISSUE_TYPES,
  MAINTENANCE_TASK_LABELS,
  MAINTENANCE_TASK_TYPES,
  PH_SOURCES,
  WATER_QUALITY_PARAMS,
} from "@/lib/config/reference-data";
import { DATASET_LABELS, type HistoryDataset, type HistoryRow } from "@/lib/history/datasets";
import { EVENT_TIME_COLUMNS, prepareHistoryCorrection } from "@/lib/history/correction";
import { getPacificDateTimeParts } from "@/lib/pacific-date-time";
import { createClient } from "@/lib/supabase/client";
import { focusClass } from "@/components/ui/app-layout";
import { cn } from "@/lib/utils";

type DraftValue = string | boolean | string[];
type Draft = Record<string, DraftValue>;
type RecordData = Record<string, unknown>;
type FoodOption = { id: number; name: string; is_active: boolean; default_unit: string };

const TABLES: Record<HistoryDataset, string> = {
  daily_check: "daily_checks",
  feeding: "feeding_logs",
  water_quality: "water_quality_readings",
  chemical_addition: "chemical_additions",
  health_observation: "health_observations",
  maintenance: "maintenance_logs",
  star_treatment: "star_treatments",
};

const textValue = (record: RecordData, key: string) => {
  const value = record[key];
  return value === null || value === undefined ? "" : String(value);
};

function draftFromRecord(dataset: HistoryDataset, record: RecordData): Draft {
  const values: Draft = {};
  const addText = (...keys: string[]) => keys.forEach((key) => { values[key] = textValue(record, key); });
  const addNotes = (key = "notes") => { values[key] = textValue(record, key); };
  const eventTime = record[EVENT_TIME_COLUMNS[dataset]];
  if (typeof eventTime === "string") {
    const { date, time } = getPacificDateTimeParts(new Date(eventTime));
    values.event_date = date;
    values.event_time = time;
  }
  switch (dataset) {
    case "daily_check":
      values.water_running = record.water_running === true;
      addText("sump_level_checked", "temperature");
      addNotes();
      break;
    case "feeding":
      addText("food_catalog_id", "amount_value", "consumption_status");
      addNotes();
      break;
    case "water_quality":
      addText("ph_source", ...WATER_QUALITY_PARAMS.map((parameter) => parameter.key));
      addNotes();
      break;
    case "chemical_addition":
      addText("chemical_name", "amount", "unit", "reason");
      break;
    case "health_observation":
      addText("observation_period", "severity", "spine_count", "arm_curling_percent");
      values.issues = Array.isArray(record.issues) ? record.issues.filter((issue): issue is string => typeof issue === "string") : [];
      addNotes();
      break;
    case "maintenance":
      addText("task_type");
      addNotes();
      break;
    case "star_treatment":
      addText("treatment_type", "amount", "unit", "concentration", "concentration_unit");
      addNotes();
      break;
  }
  return values;
}

function asText(draft: Draft, key: string) {
  const value = draft[key];
  return typeof value === "string" ? value : "";
}

function asBoolean(draft: Draft, key: string) {
  return draft[key] === true;
}

function asStrings(draft: Draft, key: string) {
  const value = draft[key];
  return Array.isArray(value) ? value : [];
}

function errorMessage(code: string | undefined, message: string | undefined, dataset: HistoryDataset) {
  if (code === "PGRST116" || code === "P0002") return "This record no longer exists or you can't edit it.";
  if (code === "42501") return "You don't have permission to edit this record.";
  if (code === "23514" && dataset === "water_quality" && message?.includes("Notes are required when")) {
    return "Add notes for readings outside their target range.";
  }
  if (code === "23514" && message?.includes("Probiotics")) return "Record Probiotics as an individual Star treatment.";
  if (code === "23514") return "These values don't meet a database rule. Check the fields and try again.";
  return "The correction could not be saved. Your changes are still here; try again.";
}

export function HistoryEditForm({
  row,
  onCancel,
  onDirtyChange,
  onSavingChange,
  onSaved,
}: {
  row: HistoryRow;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  onSaved: () => void;
}) {
  const router = useRouter();
  const [record, setRecord] = useState<RecordData | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [initialDraft, setInitialDraft] = useState<Draft | null>(null);
  const [dirtyFields, setDirtyFields] = useState<Set<string>>(new Set());
  const [foods, setFoods] = useState<FoodOption[]>([]);
  const [foodsUnavailable, setFoodsUnavailable] = useState(false);
  const [loadingError, setLoadingError] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  useEffect(() => {
    let active = true;
    async function load() {
      const client = createClient();
      const { data, error } = await client.from(TABLES[row.dataset]).select("*").eq("id", row.id).maybeSingle();
      if (!active) return;
      if (error || !data) {
        setLoadingError(true);
        return;
      }
      const loaded = data as RecordData;
      const nextDraft = draftFromRecord(row.dataset, loaded);
      setRecord(loaded);
      setDraft(nextDraft);
      setInitialDraft(nextDraft);
      if (row.dataset === "feeding") {
        const { data: catalog, error: catalogError } = await client.from("food_catalog").select("id, name, is_active, default_unit").order("name");
        if (!active) return;
        if (catalogError) setFoodsUnavailable(true);
        else setFoods((catalog ?? []) as FoodOption[]);
      }
    }
    void load();
    return () => { active = false; };
  }, [row.dataset, row.id]);

  function updateDraftValues(updates: Record<string, DraftValue>) {
    if (!initialDraft) return;
    const next = new Set(dirtyFields);
    for (const [key, value] of Object.entries(updates)) {
      const original = initialDraft[key];
      const same = Array.isArray(original) && Array.isArray(value)
        ? original.length === value.length && original.every((item) => value.includes(item))
        : original === value;
      if (same) next.delete(key);
      else next.add(key);
    }
    setDraft((current) => current ? { ...current, ...updates } : current);
    setDirtyFields(next);
    onDirtyChange(next.size > 0);
    setMessage(null);
  }

  function updateDraft(key: string, value: DraftValue) {
    updateDraftValues({ [key]: value });
  }

  const changeText = (key: string) => (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    updateDraft(key, event.target.value);
  const id = (key: string) => `history-edit-${row.dataset}-${row.id}-${key}`;
  const label = (key: string, title: string) => <Label htmlFor={id(key)}>{title}</Label>;
  const textField = (key: string, title: string, options: { type?: string; min?: string; max?: string; step?: string; required?: boolean; maxLength?: number } = {}) => (
    <div key={key} className="grid gap-2">
      {label(key, title)}
      <Input
        id={id(key)}
        type={options.type ?? "text"}
        min={options.min}
        max={options.max}
        step={options.step}
        required={options.required}
        maxLength={options.maxLength}
        value={asText(draft!, key)}
        onChange={changeText(key)}
        className={cn(focusClass, (options.type === "date" || options.type === "time") && nativePickerClassName)}
      />
    </div>
  );
  const selectField = (key: string, title: string, options: Array<{ value: string; label: string }>) => (
    <div className="grid gap-2">
      {label(key, title)}
      <select id={id(key)} value={asText(draft!, key)} onChange={changeText(key)}
        className={cn("h-10 w-full rounded-md border border-input bg-background px-3 text-base md:text-sm", focusClass)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </div>
  );
  const notesField = (key = "notes") => (
    <div className="grid gap-2 sm:col-span-2">
      {label(key, key === "reason" ? "Reason" : "Notes")}
      <Textarea id={id(key)} maxLength={2000} value={asText(draft!, key)} onChange={changeText(key)} className={focusClass} />
    </div>
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!record || savingRef.current) return;
    setMessage(null);
    savingRef.current = true;
    setSaving(true);
    onSavingChange(true);

    const client = createClient();
    let submitRecord = record;
    let submitDraft = draft!;
    if (row.dataset === "star_treatment") {
      const { data: latest, error } = await client.from("star_treatments").select("*").eq("id", row.id).maybeSingle();
      if (error || !latest) {
        setMessage(latest ? errorMessage(error?.code, error?.message, row.dataset) : "This record no longer exists or you can't edit it.");
        savingRef.current = false;
        setSaving(false);
        onSavingChange(false);
        return;
      }
      submitRecord = latest as RecordData;
      submitDraft = draftFromRecord(row.dataset, submitRecord);
      for (const key of dirtyFields) submitDraft[key] = draft![key];
    }

    const prepared = prepareHistoryCorrection(
      row.dataset,
      submitDraft,
      dirtyFields,
      submitRecord,
      new Date().toISOString(),
    );
    if (!prepared.ok) {
      setMessage(prepared.message);
      savingRef.current = false;
      setSaving(false);
      onSavingChange(false);
      return;
    }
    const result = prepared.correction.kind === "star-treatment"
      ? await client.rpc("update_star_treatment", {
        p_treatment_id: row.id,
        p_treatment_type: prepared.correction.values.treatment_type,
        p_amount: prepared.correction.values.amount,
        p_unit: prepared.correction.values.unit,
        p_concentration: prepared.correction.values.concentration,
        p_concentration_unit: prepared.correction.values.concentration_unit,
        p_notes: prepared.correction.values.notes,
        p_catalog_id: null,
        ...(prepared.correction.values.administered_at
          ? { p_administered_at: prepared.correction.values.administered_at }
          : {}),
      })
      : await client.from(prepared.correction.table)
        .update(prepared.correction.values)
        .eq("id", row.id)
        .select("id")
        .single();

    if (result.error) {
      setMessage(errorMessage(result.error.code, result.error.message, row.dataset));
      savingRef.current = false;
      setSaving(false);
      onSavingChange(false);
      return;
    }
    if (!result.data) {
      setMessage("This record no longer exists or you can't edit it.");
      savingRef.current = false;
      setSaving(false);
      onSavingChange(false);
      return;
    }
    savingRef.current = false;
    setSaving(false);
    onSavingChange(false);
    onDirtyChange(false);
    router.refresh();
    onSaved();
  }

  if (loadingError) {
    return <p role="alert" className="text-sm text-red-600">This record could not be loaded for editing. Close the details and try again.</p>;
  }
  if (!draft) return <p role="status" className="text-sm text-muted-foreground">Loading record…</p>;

  return <form onSubmit={(event) => void submit(event)} className="space-y-5">
    <p className="text-sm text-muted-foreground">
      Correcting {DATASET_LABELS[row.dataset]}. Location, animal, recorder, and entry time stay unchanged.
    </p>
    <div className="grid gap-4 sm:grid-cols-2">
      {textField("event_date", "Date", { type: "date", required: true })}
      {textField("event_time", "Time (Pacific)", { type: "time", required: true })}
      {row.dataset === "daily_check" && <>
        <div className="grid gap-2">
          {label("water_running", "Water running")}
          <select id={id("water_running")} value={asBoolean(draft, "water_running") ? "true" : "false"}
            onChange={(event) => updateDraft("water_running", event.target.value === "true")}
            className={cn("h-10 w-full rounded-md border border-input bg-background px-3 text-base md:text-sm", focusClass)}>
            <option value="true">Yes</option>
            <option value="false">No</option>
          </select>
        </div>
        {selectField("sump_level_checked", "Sump level checked", [
          { value: "", label: "Not recorded" },
          { value: "true", label: "Yes" },
          { value: "false", label: "No" },
        ])}
        {textField("temperature", "Temperature (°C)", { type: "number", step: "0.01" })}
        {notesField()}
      </>}
      {row.dataset === "feeding" && <>
        <div className="grid gap-2">
          {label("food_catalog_id", "Food")}
          <select id={id("food_catalog_id")} value={asText(draft, "food_catalog_id")} onChange={changeText("food_catalog_id")}
            disabled={foodsUnavailable} className={cn("h-10 w-full rounded-md border border-input bg-background px-3 text-base md:text-sm", focusClass)}>
            {foods.filter((food) => food.is_active || String(food.id) === asText(draft, "food_catalog_id")).map((food) =>
              <option key={food.id} value={food.id}>{food.name}{food.is_active ? "" : " (retired)"}</option>)}
          </select>
          {foodsUnavailable && <p role="alert" className="text-sm text-red-600">Food choices could not be loaded. Other fields can still be corrected.</p>}
        </div>
        {textField("amount_value", `Amount (${foods.find((food) => String(food.id) === asText(draft, "food_catalog_id"))?.default_unit ?? row.amount_unit ?? "unit"})`, { type: "number", min: "0", step: "any" })}
        {selectField("consumption_status", "Consumption", [
          { value: "", label: "Not checked" },
          ...CONSUMPTION_STATUSES.map((status) => ({ value: status, label: status[0].toUpperCase() + status.slice(1) })),
        ])}
        {notesField()}
      </>}
      {row.dataset === "water_quality" && <>
        {selectField("ph_source", "pH source", [{ value: "", label: "Not recorded" }, ...PH_SOURCES.map((source) => ({ value: source, label: source === "apex_probe" ? "Apex probe" : "Manual" }))])}
        {WATER_QUALITY_PARAMS.map((parameter) => textField(parameter.key, parameter.unit ? `${parameter.label} (${parameter.unit})` : parameter.label, { type: "number", step: "any" }))}
        {notesField()}
      </>}
      {row.dataset === "chemical_addition" && <>
        {textField("chemical_name", "Chemical or product", { required: true, maxLength: 200 })}
        {textField("amount", "Amount", { type: "number", min: "0", step: "any", required: true })}
        {textField("unit", "Unit", { required: true, maxLength: 50 })}
        {notesField("reason")}
      </>}
      {row.dataset === "health_observation" && <>
        {selectField("observation_period", "Observation period", [
          ...(row.observation_period ? [] : [{ value: "", label: "Not recorded" }]),
          ...CHECK_TYPES.map((period) => ({ value: period, label: period })),
        ])}
        {selectField("severity", "Severity", [1, 2, 3, 4, 5].map((value) => ({ value: String(value), label: String(value) })))}
        <fieldset className="grid gap-2 sm:col-span-2">
          <legend className="text-sm font-medium">Observed issues</legend>
          {HEALTH_ISSUE_TYPES.map((issue) => <label key={issue} className="flex min-h-9 items-center gap-2 text-sm">
            <input type="checkbox" checked={asStrings(draft, "issues").includes(issue)}
              onChange={(event) => {
                const nextIssues = event.target.checked
                  ? [...asStrings(draft, "issues"), issue]
                  : asStrings(draft, "issues").filter((value) => value !== issue);
                updateDraftValues({
                  issues: nextIssues,
                  ...(!event.target.checked && issue === "arm_curling" ? { arm_curling_percent: "" } : {}),
                });
              }}
              className="size-4 accent-foreground" />
            {HEALTH_ISSUE_LABELS[issue]}
          </label>)}
        </fieldset>
        {asStrings(draft, "issues").includes("spine_drop") && textField("spine_count", "Spines found", { type: "number", min: "1", step: "1" })}
        {asStrings(draft, "issues").includes("arm_curling") && selectField("arm_curling_percent", "Percentage of arms curling", [
          { value: "", label: "Not recorded" },
          ...ARM_CURLING_PERCENTAGES.map((percentage) => ({ value: String(percentage), label: `${percentage}%` })),
        ])}
        {notesField()}
      </>}
      {row.dataset === "maintenance" && selectField("task_type", "Task", MAINTENANCE_TASK_TYPES.map((value) => ({ value, label: MAINTENANCE_TASK_LABELS[value] })))}
      {row.dataset === "maintenance" && notesField()}
      {row.dataset === "star_treatment" && <>
        {textField("treatment_type", "Treatment", { required: true, maxLength: 100 })}
        {textField("amount", "Amount", { type: "number", min: "0", step: "any" })}
        {textField("unit", "Amount unit", { maxLength: 50 })}
        {textField("concentration", "Concentration", { type: "number", min: "0", step: "any" })}
        {textField("concentration_unit", "Concentration unit", { maxLength: 50 })}
        {notesField()}
      </>}
    </div>
    {message && <p role="alert" className="text-sm text-red-600">{message}</p>}
    <div className="sticky bottom-0 flex justify-end gap-2 border-t bg-background/95 py-3">
      <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>Cancel</Button>
      <Button type="submit" disabled={saving || dirtyFields.size === 0}>
        {saving ? "Saving…" : "Save changes"}
      </Button>
    </div>
  </form>;
}
