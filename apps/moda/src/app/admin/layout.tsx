// Layout raíz del admin (dueño) en /admin. Los tokens del scope `.moda-admin`
// viven en globals.css (la caja los reusa en la alta rápida). NO mete guard — el guard
// y el shell viven en el layout del grupo (panel) para que /admin/login quede
// fuera de la protección.

export default function AdminRootLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="moda-admin min-h-screen">
      {children}
    </div>
  );
}
