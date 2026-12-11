import { useLocalStorage } from './useLocalStorage';
import { useMobileLayoutAccess } from './useMobileLayoutAccess';
import { z } from 'zod';
import { MOBILE_LAYOUT_ENABLED } from './mobileLayoutFlag';

type LayoutMode = 'desktop' | 'mobile';


// Ревью 0.11.51 (M1): автоопределение — одно на загрузку страницы. Иначе каждый компонент
// считал макет по ширине в момент своего появления: после поворота планшета оболочка
// оставалась телефонной, а профиль (ProfileRoute) уводил на десктопный адрес.
// ponytail: макет без ручного выбора пересчитывается только перезагрузкой — как оболочка.
let pageDefault: LayoutMode | null = null;
function getDefaultLayoutMode(): LayoutMode {
  if (typeof window === 'undefined') return 'desktop';
  return (pageDefault ??= detectLayoutMode());
}
/** Тесты, меняющие ширину окна между случаями, — как новая загрузка страницы. */
export function resetLayoutDefaultForTests(): void { pageDefault = null; }
function detectLayoutMode(): LayoutMode {
  const isMobile =
    window.innerWidth < 768 ||
    (window.matchMedia('(pointer: coarse)').matches && window.innerWidth < 1024);
  return isMobile ? 'mobile' : 'desktop';
}

// Auto-detects 'mobile' on narrow screens / touch devices by default,
// while preserving explicit manual toggles in localStorage ('layout-mode-v4').
// Явный выбор человека (в том числе desktop, сохранённый Ctrl/⌘+M) сильнее
// автоопределения; без права на мобильный макет он всё равно уступает десктопу.
export function useLayoutMode() {
  const allowed = useMobileLayoutAccess();
  const [storedMode, setLayoutMode] = useLocalStorage<LayoutMode>(
    'layout-mode-v4',
    getDefaultLayoutMode(),
    z.enum(['desktop', 'mobile'])
  );

  const layoutMode: LayoutMode = (MOBILE_LAYOUT_ENABLED || allowed) ? storedMode : 'desktop';

  // MC-6: чего человек хочет, ещё до ответа базы. Окно первого входа по этому
  // признаку понимает, что ему есть смысл подождать RPC, а не показывать
  // десктопный набор окон.
  return { layoutMode, setLayoutMode, mobilePreferred: storedMode === 'mobile' };
}
