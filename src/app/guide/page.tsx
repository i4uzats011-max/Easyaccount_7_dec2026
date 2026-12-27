import { Suspense } from "react";
import { ErpGuideDeck } from "@/components/ErpGuideDeck";

async function GuideLoader({
  searchParams,
}: {
  searchParams: Promise<{ module?: string; topic?: string }>;
}) {
  const sp = await searchParams;
  return <ErpGuideDeck initialModuleId={sp.module} initialTopic={sp.topic} />;
}

export default function GuidePage(props: {
  searchParams: Promise<{ module?: string; topic?: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center text-sm font-semibold">
          Loading EasyAccount ERP Video PPT Academy (10 Modules • 41 Timestamped Topics)...
        </div>
      }
    >
      <GuideLoader searchParams={props.searchParams} />
    </Suspense>
  );
}
