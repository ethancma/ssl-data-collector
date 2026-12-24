import { Suspense } from "react";
import { notFound } from "next/navigation";

import type { FeedingScheduleRecord } from "@/components/settings/feeding-schedule-editor";
import { SystemScheduleManager } from "@/components/settings/system-schedule-manager";
import { pacificDateKey } from "@/lib/pacific-date-time";
import { getCurrentProfile } from "@/lib/supabase/current-profile";
import { createClient } from "@/lib/supabase/server";
import type { ScheduledActivity } from "@/lib/systems/activity-schedule";
import type { TankPosition } from "@/lib/systems/feeding-schedule";

export default async function SystemSchedulesPage() {
  const profile = await getCurrentProfile();
  const canManageSchedules =
    profile?.status === "active" &&
    ["admin", "technician"].includes(profile.role);

  if (!canManageSchedules) {
    notFound();
  }

  return (
    <div className="flex w-full flex-col gap-6">
      <header className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground">Settings</p>
        <h1 className="text-3xl font-semibold tracking-tight">System schedules</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Set the days each system is fed, tested, and has its filters swapped. Home and Systems
          use these to show what’s due today and what’s overdue.
        </p>
      </header>

      <Suspense
        fallback={
          <div className="flex flex-col rounded-md border p-4 text-sm text-muted-foreground">
            Loading system schedules…
          </div>
        }
      >
        <SystemSchedulesContent />
      </Suspense>
    </div>
  );
}

async function SystemSchedulesContent() {
  const supabase = await createClient();
  const [systemsResult, tanksResult, feedingResult, activityResult] = await Promise.all([
    supabase
      .from("systems")
      .select("id, name, requires_weekly_water_quality")
      .order("name", { ascending: true })
      .order("id", { ascending: true }),
    supabase
      .from("tanks")
      .select("id, system_id, name")
      .order("name", { ascending: true })
      .order("id", { ascending: true }),
    supabase.from("feeding_schedules").select("id, system_id, tank_position, size_liters, weekdays"),
    supabase.from("system_activity_schedules").select("id, system_id, activity, weekdays"),
  ]);

  return (
    <SystemScheduleManager
      systems={(systemsResult.data ?? []).map((system) => ({
        id: system.id,
        name: system.name,
        requiresWeeklyWaterQuality: system.requires_weekly_water_quality,
      }))}
      tanks={(tanksResult.data ?? []).map((tank) => ({
        id: tank.id,
        systemId: tank.system_id,
        name: tank.name,
      }))}
      initialFeedingSchedules={(feedingResult.data ?? []).map(
        (schedule): FeedingScheduleRecord => ({
          id: schedule.id,
          systemId: schedule.system_id,
          tankPosition: schedule.tank_position as TankPosition | null,
          sizeLiters: schedule.size_liters === null ? null : Number(schedule.size_liters),
          weekdays: schedule.weekdays as number[],
        }),
      )}
      initialActivitySchedules={(activityResult.data ?? []).map((schedule) => ({
        id: schedule.id,
        systemId: schedule.system_id,
        activity: schedule.activity as ScheduledActivity,
        weekdays: schedule.weekdays as number[],
      }))}
      todayKey={pacificDateKey(new Date())}
      loadError={
        systemsResult.error?.message ??
        tanksResult.error?.message ??
        feedingResult.error?.message ??
        activityResult.error?.message
      }
    />
  );
}
