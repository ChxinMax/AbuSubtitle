// hash 路由：形如 #/new?mode=media，拆出 path 供路由匹配，query 供页面读取。
import { useState, useEffect, useCallback } from 'react';

export function parseHash() {
  const raw = (location.hash || '#/AbuSubtitle').replace(/^#/, '') || '/AbuSubtitle';
  const qi = raw.indexOf('?');
  const path = qi < 0 ? raw : raw.slice(0, qi);
  const params = {};
  if (qi >= 0) new URLSearchParams(raw.slice(qi + 1)).forEach((v, k) => { params[k] = v; });
  return { path, params };
}

export function useHashRoute() {
  const [route, setRoute] = useState(() => parseHash().path);
  useEffect(() => {
    const on = () => setRoute(parseHash().path);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const go = useCallback((p) => { location.hash = p; }, []);
  return [route, go];
}
