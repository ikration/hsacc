import Image from "next/image";
export function AuthPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-2xl border border-line bg-white p-6 shadow-sm">
        <Image src="/logo.png" alt="Husaini Shop" width={848} height={321} className="mx-auto mb-4 h-auto w-48" priority />
        <h1 className="mb-4 text-center text-lg font-semibold">{title}</h1>
        {children}
      </div>
    </div>
  );
}
