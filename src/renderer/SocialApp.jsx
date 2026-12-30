import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import DbGate from '@/components/DbGate.jsx';
import ErrorBoundary from '@/components/ErrorBoundary.jsx';
import Gate from '@/components/Gate.jsx';
import FeatureRoute from '@/components/FeatureRoute.jsx';
import SocialAppShell from '@/components/social/SocialAppShell.jsx';
import SocialPage from '@/pages/SocialPage.jsx';

const SocialShop = lazy(() => import('@/pages/SocialShopPage.jsx'));
const MembersPage = lazy(() => import('@/pages/MembersPage.jsx'));

// The separate SoftGlaze Social Publisher app (main.jsx picks it by window.softglaze.edition): the same sign-in and the same
// Social Publisher pages as SoftGlaze Browser, in a window of their own.
export default function SocialApp() {
  const { pathname } = useLocation();
  return (
    <DbGate>
      <Gate>
        <SocialAppShell>
          <ErrorBoundary resetKey={pathname}>
            <Suspense fallback={null}>
              <Routes>
                <Route path="/social/:tab" element={<FeatureRoute feature="social"><SocialPage standalone /></FeatureRoute>} />
                <Route path="/addons" element={<SocialShop />} />
                <Route path="/members" element={<FeatureRoute feature="members"><MembersPage /></FeatureRoute>} />
                <Route path="*" element={<Navigate to="/social/home" replace />} />
              </Routes>
            </Suspense>
          </ErrorBoundary>
        </SocialAppShell>
      </Gate>
    </DbGate>
  );
}
