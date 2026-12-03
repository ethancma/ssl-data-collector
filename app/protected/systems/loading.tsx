import { Tile } from "@/components/ui/app-layout";

export default function Loading() {
  return (
    <Tile className="p-4 sm:p-6">
      <div role="status" aria-label="Loading systems" className="space-y-2">
        {Array.from({ length: 6 }, (_, index) => <div key={index} className="h-11 animate-pulse rounded-xl bg-background/60" />)}
      </div>
    </Tile>
  );
}
