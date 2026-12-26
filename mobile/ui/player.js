// One shared audio player for the saved recordings, so starting one clip stops the
// last one and every row knows which clip is playing.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";

const PlayerContext = createContext(null);

export function PlayerProvider({ children }) {
  const player = useAudioPlayer(null, { updateInterval: 200 });
  const status = useAudioPlayerStatus(player);
  const [currentId, setCurrentId] = useState(null);
  const currentUri = useRef(null);

  useEffect(() => {
    if (status.didJustFinish) {
      player.pause();
      player.seekTo(0).catch(() => {});
    }
  }, [status.didJustFinish, player]);

  const toggle = useCallback(
    (item) => {
      if (!item?.audio_uri) return;
      if (currentId === item.id && currentUri.current === item.audio_uri) {
        if (status.playing) player.pause();
        else {
          if (status.duration && status.currentTime >= status.duration - 0.05) player.seekTo(0).catch(() => {});
          player.play();
        }
        return;
      }
      currentUri.current = item.audio_uri;
      setCurrentId(item.id);
      player.replace({ uri: item.audio_uri });
      player.play();
    },
    [currentId, player, status.playing, status.duration, status.currentTime]
  );

  const stop = useCallback(() => {
    player.pause();
    setCurrentId(null);
    currentUri.current = null;
  }, [player]);

  const seek = useCallback((seconds) => player.seekTo(seconds).catch(() => {}), [player]);

  const value = useMemo(
    () => ({
      currentId,
      playing: Boolean(status.playing),
      position: status.currentTime || 0,
      duration: status.duration || 0,
      toggle,
      stop,
      seek,
    }),
    [currentId, status.playing, status.currentTime, status.duration, toggle, stop, seek]
  );
  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}

export function usePlayer() {
  const value = useContext(PlayerContext);
  if (!value) throw new Error("usePlayer must be used inside PlayerProvider");
  return value;
}

export const formatClock = (seconds) => {
  const s = Math.max(0, Math.round(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
