import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Toaster } from "sonner";
import "./globals.css";

const sans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const mono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Quiqshift",
  description: "Schedules, keys, preferences and attendance for your team.",
};

const themeScript = `try{var t=localStorage.getItem('theme');if(t)document.documentElement.dataset.theme=t}catch(e){}`;
// Marks whatever is scrolling with [data-scrolling] so its scrollbar shows, then hides it ~1s later.
const scrollScript = `(function(){var w=new WeakMap();document.addEventListener('scroll',function(e){var el=e.target===document?document.documentElement:e.target;if(!el||!el.setAttribute)return;el.setAttribute('data-scrolling','');clearTimeout(w.get(el));w.set(el,setTimeout(function(){el.removeAttribute('data-scrolling')},1000))},{capture:true,passive:true})})()`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <script dangerouslySetInnerHTML={{ __html: scrollScript }} />
      </head>
      <body className="min-h-full">
        {children}
        <Toaster
          position="bottom-right"
          toastOptions={{
            style: {
              background: "var(--surface-2)",
              color: "var(--text)",
              border: "1px solid var(--line-strong)",
              borderRadius: 12,
              fontSize: 13,
            },
          }}
        />
      </body>
    </html>
  );
}
