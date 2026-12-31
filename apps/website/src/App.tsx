import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { Nav } from './components/Nav';
import { Footer } from './components/Footer';
import { Home } from './pages/Home';
import { DocsLayout } from './pages/docs/DocsLayout';

const Download = lazy(() => import('./pages/Download').then((m) => ({ default: m.Download })));
const Releases = lazy(() => import('./pages/Releases').then((m) => ({ default: m.Releases })));
const Changelog = lazy(() => import('./pages/Changelog').then((m) => ({ default: m.Changelog })));
const Status = lazy(() => import('./pages/Status').then((m) => ({ default: m.Status })));
const Account = lazy(() => import('./pages/Account').then((m) => ({ default: m.Account })));
const Privacy = lazy(() => import('./pages/Privacy').then((m) => ({ default: m.Privacy })));
const Terms = lazy(() => import('./pages/Terms').then((m) => ({ default: m.Terms })));
const NotFound = lazy(() => import('./pages/NotFound').then((m) => ({ default: m.NotFound })));
const DocsHome = lazy(() => import('./pages/docs/DocsHome').then((m) => ({ default: m.DocsHome })));
const Installation = lazy(() => import('./pages/docs/Installation').then((m) => ({ default: m.Installation })));
const Providers = lazy(() => import('./pages/docs/Providers').then((m) => ({ default: m.Providers })));
const Cloud = lazy(() => import('./pages/docs/Cloud').then((m) => ({ default: m.Cloud })));
const Shortcuts = lazy(() => import('./pages/docs/Shortcuts').then((m) => ({ default: m.Shortcuts })));
const Models = lazy(() => import('./pages/docs/Models').then((m) => ({ default: m.Models })));
const Architecture = lazy(() => import('./pages/docs/Architecture').then((m) => ({ default: m.Architecture })));

function RouteEffects() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    if (hash) {
      const el = document.getElementById(hash.slice(1));
      if (el) {
        el.scrollIntoView();
        return;
      }
    }
    window.scrollTo(0, 0);
  }, [pathname, hash]);
  return null;
}

function RouteFallback() {
  return (
    <div className="site-container py-24" aria-busy="true" aria-live="polite">
      <div className="h-4 w-28 animate-pulse rounded bg-raised" />
      <div className="mt-4 h-8 w-72 max-w-full animate-pulse rounded bg-raised" />
      <div className="mt-4 h-3 w-full max-w-xl animate-pulse rounded bg-raised" />
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <RouteEffects />
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-[60] focus:rounded-[3px] focus:border focus:border-line focus:bg-raised focus:px-3 focus:py-2 focus:text-[13px] focus:text-ink"
      >
        Skip to content
      </a>
      <div className="flex min-h-screen flex-col">
        <Nav />
        <main id="main-content" className="flex-1">
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/download" element={<Download />} />
              <Route path="/docs" element={<DocsLayout />}>
                <Route index element={<DocsHome />} />
                <Route path="installation" element={<Installation />} />
                <Route path="providers" element={<Providers />} />
                <Route path="cloud" element={<Cloud />} />
                <Route path="shortcuts" element={<Shortcuts />} />
                <Route path="models" element={<Models />} />
                <Route path="architecture" element={<Architecture />} />
              </Route>
              <Route path="/releases" element={<Releases />} />
              <Route path="/changelog" element={<Changelog />} />
              <Route path="/status" element={<Status />} />
              <Route path="/account" element={<Account />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/terms" element={<Terms />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
        </main>
        <Footer />
      </div>
    </BrowserRouter>
  );
}
