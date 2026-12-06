import { Suspense } from "react";
import { AuthForm } from "@/components/AuthForm";

async function AuthPageContent({
  params,
}: {
  params: Promise<{ path: string }>;
}) {
  const { path } = await params;
  return <AuthForm mode={path} />;
}

export default function AuthPage({
  params,
}: {
  params: Promise<{ path: string }>;
}) {
  return (
    <Suspense fallback={<div className="min-h-screen bg-slate-950" />}>
      <AuthPageContent params={params} />
    </Suspense>
  );
}
