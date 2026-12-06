import { useCallback, useEffect, useState } from "react";
import { HomePage } from "./components/HomePage.tsx";
import { RoomPage } from "./components/RoomPage.tsx";

export interface Route {
  name: "home" | "room";
  roomId?: string;
}

export function parseRoute(pathname: string): Route {
  const match = /^\/r\/([A-Za-z0-9_-]{8,32})\/?$/.exec(pathname);
  return match ? { name: "room", roomId: match[1]! } : { name: "home" };
}

export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.pathname));

  useEffect(() => {
    const onPop = (): void => setRoute(parseRoute(window.location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const navigate = useCallback((path: string) => {
    window.history.pushState({}, "", path);
    setRoute(parseRoute(path));
  }, []);

  return route.name === "room" && route.roomId ? (
    <RoomPage key={route.roomId} roomId={route.roomId} navigate={navigate} />
  ) : (
    <HomePage navigate={navigate} />
  );
}
