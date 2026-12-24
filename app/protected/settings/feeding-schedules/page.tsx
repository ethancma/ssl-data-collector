import { redirect } from "next/navigation";

// Feeding schedules moved into System schedules; keep old bookmarks working.
export default function FeedingSchedulesPage() {
  redirect("/protected/settings/system-schedules");
}
