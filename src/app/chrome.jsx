/** Small always-visible app chrome widgets. */
import { useEffect, useState } from "react";

export function ClearFiltersButton({ activeTab }) {
  const [hasFilters, setHasFilters] = useState(() => window.location.hash.includes("?"));
  useEffect(() => {
    const check = () => setHasFilters(window.location.hash.includes("?"));
    window.addEventListener("hashchange", check);
    window.addEventListener("popstate", check);
    // Poll briefly since replaceState doesn't fire events
    const id = setInterval(check, 500);
    return () => { window.removeEventListener("hashchange", check); window.removeEventListener("popstate", check); clearInterval(id); };
  }, []);
  return (
    <button
      onClick={() => {
        history.replaceState(null, "", `#/${activeTab || "play"}`);
        window.dispatchEvent(new PopStateEvent("popstate"));
        setHasFilters(false);
      }}
      title="Clear all URL filters and reset to current tab"
      className={`clear-filters-btn ${hasFilters ? "active" : "inactive"}`}
    >
      ↺
    </button>
  );
}

export function ScrollToTop() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const onScroll = () => setVisible(window.scrollY > 400);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  if (!visible) return null;
  return (
    <button
      onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
      className="scroll-to-top"
      title="Scroll to top"
    >
      ↑
    </button>
  );
}
