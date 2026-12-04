import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { fetchStore } from '@/lib/store-data';
import { cldImage } from '@/lib/cloudinary';
import RewardWheel, { TrackedLink } from './RewardWheel';

export const metadata: Metadata = { title: 'Conecta con Master Burguer’s' };

export default async function Conecta({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (slug !== 'master-burguer-s') notFound();
  const home = 'https://master-burguer-s.mrtpvrest.com';
  const store = await fetchStore(slug).catch(() => null);
  const name = store?.name || 'Master Burguer’s';
  const digits = (store?.whatsappNumber || store?.whatsappOrder?.number || '').replace(/\D/g, '');
  const phone = digits.length === 10 ? '52' + digits : digits;
  const maps = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent("Master Burguer's Colorines Valle de Bravo");
  const links = [
    { event: 'menu', icon: '🍔', label: 'Ver menú y pedir en línea', href: home },
    ...(phone.length >= 12 && phone.length <= 15 ? [{ event: 'whatsapp', icon: '💬', label: 'Escríbenos por WhatsApp', href: 'https://wa.me/' + phone }] : []),
    { event: 'maps', icon: '📍', label: 'Cómo llegar', href: maps },
    { event: 'review', icon: '⭐', label: 'Encuéntranos en Google y deja tu reseña', href: maps },
  ];
  return (
    <main className="min-h-screen bg-[#101010] px-5 py-10 text-white">
      <div className="mx-auto max-w-md text-center">
        {store?.logo && <img src={cldImage(store.logo, { width: 320 }) || store.logo} alt={name} className="mx-auto mb-5 h-32 w-32 rounded-2xl object-contain" />}
        <h1 className="text-3xl font-black text-orange-400">{name}</h1>
        <p className="mt-2 text-sm text-neutral-300">Colorines, Valle de Bravo</p>
        <p className="my-7 text-lg font-bold">¡Gracias por ser parte de nuestra familia!</p>
        <nav aria-label="Enlaces del restaurante" className="space-y-3">
          {links.map((link, i) => (
            <TrackedLink key={link.label} slug={slug} event={link.event} href={link.href} className={`flex min-h-16 items-center gap-3 rounded-2xl border border-amber-500/60 px-4 py-4 text-left font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-orange-400 ${i === 0 ? 'bg-orange-400 text-black' : 'bg-neutral-900 text-white'}`}>
              <span aria-hidden="true" className="text-xl">{link.icon}</span><span className="flex-1">{link.label}</span><span aria-hidden="true">›</span>
            </TrackedLink>
          ))}
        </nav>
        <RewardWheel slug={slug} />
        <p className="mt-9 text-sm text-neutral-400">Desde 2021 · Gracias por tu preferencia</p>
      </div>
    </main>
  );
}
