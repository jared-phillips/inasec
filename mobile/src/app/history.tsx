import { day, money, statusWord } from "@/lib/format";
import { useLoad } from "@/lib/load";
import type { Job } from "@/lib/types";
import { Empty, Failed, Line, Loading, Page, T, Tag } from "@/ui";
import { View } from "react-native";

export default function History() {
  const { data, error, load } = useLoad<{ jobs: Job[] }>("tradie/history");
  if (!data) return error ? <Failed text={error} retry={load} /> : <Loading />;
  return (
    <Page onRefresh={load} gap={0}>
      {data.jobs.length ? data.jobs.map((j, i) => {
        const tone = j.status === "confirmed" ? "ok" : j.status === "disputed" || j.status === "cancelled" ? "warn" : "blue";
        return <Line key={j.id} last={i === data.jobs.length - 1} title={j.issue} note={`${j.suburb}, ${day(j.booked_at)}. ${j.id}`}
          right={<View style={{ alignItems: "flex-end", gap: 5 }}>{j.status === "cancelled" ? null : <T v="strong" style={{ fontVariant: ["tabular-nums"] }}>{money(j.late ? 0 : j.you_get)}</T>}<Tag label={statusWord[j.status] || j.status} tone={tone} /></View>} />;
      }) : <Empty icon="list-outline" title="No jobs yet" text="Jobs you're booked for show up here." />}
    </Page>
  );
}
