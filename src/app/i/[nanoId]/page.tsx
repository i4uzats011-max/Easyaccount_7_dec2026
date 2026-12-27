import { Suspense } from "react";
import { PublicInvoiceViewer } from "@/components/PublicInvoiceViewer";

async function PublicInvoiceContent({ params }: { params: Promise<{ nanoId: string }> }) {
  const { nanoId } = await params;
  return <PublicInvoiceViewer nanoId={nanoId} />;
}

export default function PublicInvoicePage({
  params,
}: {
  params: Promise<{ nanoId: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-100 flex items-center justify-center p-6 text-sm text-slate-600">
          Loading verified invoice...
        </div>
      }
    >
      <PublicInvoiceContent params={params} />
    </Suspense>
  );
}
