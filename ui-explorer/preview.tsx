import { Component, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/app/globals.css';

declare global {
  interface Window {
    __UI_EXPLORER_READY__?: boolean;
    __UI_EXPLORER_ERROR__?: string;
  }
}

// Vite loads local modules independently of fetch(). App data requests are disabled.
window.addEventListener('error', (event) => {
  window.__UI_EXPLORER_ERROR__ = event.message;
});
window.addEventListener('unhandledrejection', (event) => {
  window.__UI_EXPLORER_ERROR__ = String(event.reason);
});
window.fetch = async () => {
  throw new Error('Data requests are disabled in UI Explorer previews.');
};

document.addEventListener('submit', (event) => event.preventDefault(), true);
for (const eventType of ['click', 'auxclick', 'contextmenu']) {
  document.addEventListener(
    eventType,
    (event) => {
      if (event.target instanceof Element && event.target.closest('a[href]')) event.preventDefault();
    },
    true,
  );
}

function Failure({ error }: { error: Error }) {
  window.__UI_EXPLORER_READY__ = false;
  window.__UI_EXPLORER_ERROR__ = error.message;
  return (
    <section className="preview-error" role="alert">
      <h1>Fixture failed</h1>
      <p>{error.message}</p>
    </section>
  );
}

class PreviewBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    const { error } = this.state;
    return error ? <Failure error={error} /> : this.props.children;
  }
}

function Ready() {
  useEffect(() => {
    let mounted = true;
    void document.fonts.ready.then(() => {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (mounted && !window.__UI_EXPLORER_ERROR__) window.__UI_EXPLORER_READY__ = true;
        }),
      );
    });
    return () => {
      mounted = false;
    };
  }, []);
  return null;
}

function Preview({ Fixture, scenario }: { Fixture: ComponentType; scenario: boolean }) {
  const [dark, setDark] = useState(false);

  function changeTheme(useDark: boolean) {
    setDark(useDark);
    document.documentElement.classList.toggle('dark', useDark);
  }

  return (
    <>
      <header className="preview-header">
        <span>
          {scenario ? 'Screen composition · fictional data' : 'Component fixture · fictional data'}
        </span>
        <label>
          Theme{' '}
          <select
            value={dark ? 'dark' : 'light'}
            onChange={(event) => changeTheme(event.target.value === 'dark')}
          >
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
      </header>
      <Fixture />
      <Ready />
    </>
  );
}

async function mount() {
  const root = createRoot(document.getElementById('app')!);
  window.__UI_EXPLORER_READY__ = false;
  const params = new URLSearchParams(window.location.search);
  const scenario = params.get('scenario');
  const name = params.get('name');

  try {
    const { componentFixtures, screenFixtures } = await import('./fixtures');
    const fixtureName = scenario ?? name ?? '';
    const registry = scenario ? screenFixtures : componentFixtures;
    if (!Object.hasOwn(registry, fixtureName))
      throw new Error(`Unknown fixture: ${fixtureName || '(missing name)'}`);
    const Fixture = registry[fixtureName];
    root.render(
      <PreviewBoundary>
        <Preview Fixture={Fixture} scenario={!!scenario} />
      </PreviewBoundary>,
    );
  } catch (error) {
    root.render(<Failure error={error instanceof Error ? error : new Error(String(error))} />);
  }
}

void mount();
