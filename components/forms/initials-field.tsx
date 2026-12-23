import type { UseFormRegisterReturn } from "react-hook-form";

import { FieldError } from "@/components/forms/field-error";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RECORDER_INITIALS_MAX } from "@/lib/validation/common-fields";

export function InitialsField({
  idPrefix,
  registration,
  error,
  label = "Your initials (optional)",
}: {
  idPrefix: string;
  registration: UseFormRegisterReturn;
  error?: string;
  label?: string;
}) {
  const id = `${idPrefix}-initials`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;

  return (
    <div className="grid content-start gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        className="w-32"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        maxLength={RECORDER_INITIALS_MAX}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${hintId} ${errorId}` : hintId}
        {...registration}
      />
      <p id={hintId} className="text-sm text-muted-foreground">
        Add these when you share a login, like IN or CdJ.
      </p>
      <FieldError id={errorId} message={error} />
    </div>
  );
}
