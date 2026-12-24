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
        aria-describedby={error ? errorId : undefined}
        {...registration}
      />
      <FieldError id={errorId} message={error} />
    </div>
  );
}
