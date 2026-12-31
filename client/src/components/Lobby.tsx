import React, { useEffect, useState } from 'react';
import { Swords, Plus, Lock, Users, KeyRound, Eye } from 'lucide-react';
import type { RoomSummary } from '../types';

interface LobbyProps {
  playerId: string;
  playerName: string;
  onChangePlayerName: (name: string) => void;
  onEnterRoom: (roomId: string) => void;
}

export const Lobby: React.FC<LobbyProps> = ({
  playerId,
  playerName,
  onChangePlayerName,
  onEnterRoom,
}) => {
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [roomName, setRoomName] = useState('');
  const [roomPassword, setRoomPassword] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [joinPwd, setJoinPwd] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsHost = window.location.port === '5173' ? 'localhost:3001' : window.location.host;
      const wsUrl = `${protocol}//${wsHost}/ws?mode=lobby`;
      ws = new WebSocket(wsUrl);
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { type: string; rooms?: RoomSummary[] };
          if (msg.type === 'LOBBY_UPDATE' && msg.rooms) {
            setRooms(msg.rooms);
          }
        } catch {
          // ignore
        }
      };
      ws.onclose = () => {
        if (!closed) {
          retryTimer = setTimeout(connect, 2000);
        }
      };
    };

    connect();

    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      ws?.close();
    };
  }, []);

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const res = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: roomName.trim() || `${playerName} 的對戰房`,
        hostId: playerId,
        hostName: playerName,
        password: roomPassword.trim() || undefined,
      }),
    });
    const data = (await res.json()) as { id?: string; error?: string };
    if (!res.ok || !data.id) {
      setError(data.error || '建立房間失敗');
      return;
    }
    onEnterRoom(data.id);
  };

  const handleJoinRoom = async (targetRoomId: string, pwd?: string) => {
    setError(null);
    const res = await fetch(`/api/rooms/${encodeURIComponent(targetRoomId)}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerId,
        playerName,
        password: pwd,
      }),
    });
    const data = (await res.json()) as { ok?: boolean; roomId?: string; error?: string };
    if (!res.ok || !data.roomId) {
      setError(data.error || '加入房間失敗');
      return;
    }
    onEnterRoom(data.roomId);
  };

  const handleSpectateRoom = async (targetRoomId: string, pwd?: string) => {
    setError(null);
    const res = await fetch(`/api/rooms/${encodeURIComponent(targetRoomId)}/spectate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerId,
        password: pwd,
      }),
    });
    const data = (await res.json()) as { ok?: boolean; roomId?: string; error?: string };
    if (!res.ok || !data.roomId) {
      setError(data.error || '進入觀戰失敗');
      return;
    }
    onEnterRoom(data.roomId);
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#2f9c8f]/35 bg-gradient-to-r from-[#111b38] via-[#111b38] to-[#2f9c8f]/20 p-6">
        <div>
          <h1 className="text-2xl font-bold text-[#4fd1c2]">對戰廣場 (Battle Plaza)</h1>
          <p className="mt-1 text-sm text-slate-300">
            建立對戰房間或輸入房號邀請好友加入，內建 Grand Archive 自動效果結算與繁中圖鑑卡表。
          </p>
        </div>

        <div>
          <label className="block text-[11px] text-slate-400">玩家暱稱</label>
          <input
            value={playerName}
            onChange={(e) => onChangePlayerName(e.target.value)}
            className="mt-0.5 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 focus:border-[#2f9c8f] focus:outline-none"
          />
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-4 py-2.5 text-sm text-rose-300">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-4">
          <form
            onSubmit={handleCreateRoom}
            className="space-y-3 rounded-xl border border-slate-800 bg-[#111b38]/80 p-4"
          >
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <Plus className="h-4 w-4 text-[#4fd1c2]" />
              開設新對戰房
            </h2>
            <div>
              <label className="block text-xs text-slate-400">房間名稱</label>
              <input
                value={roomName}
                onChange={(e) => setRoomName(e.target.value)}
                placeholder={`${playerName} 的對戰房`}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400">房間密碼（選填，留空為公開）</label>
              <input
                type="password"
                value={roomPassword}
                onChange={(e) => setRoomPassword(e.target.value)}
                placeholder="不設密碼則公開顯示"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <button
              type="submit"
              className="w-full rounded-lg bg-[#2f9c8f] py-2 text-sm font-bold text-white transition hover:bg-[#38b2a3]"
            >
              建立房間並進入
            </button>
          </form>

          <div className="space-y-3 rounded-xl border border-slate-800 bg-[#111b38]/80 p-4">
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <KeyRound className="h-4 w-4 text-sky-400" />
              透過房號加入好友
            </h2>
            <input
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              placeholder="輸入 8 碼房號 (例如 A1B2C3D4)"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm uppercase text-slate-100"
            />
            <input
              type="password"
              value={joinPwd}
              onChange={(e) => setJoinPwd(e.target.value)}
              placeholder="密碼（若無可留空）"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
            />
            <button
              onClick={() => joinCode.trim() && handleJoinRoom(joinCode.trim(), joinPwd)}
              className="w-full rounded-lg border border-sky-500/40 bg-sky-500/20 py-2 text-sm font-semibold text-sky-300 hover:bg-sky-500/30"
            >
              加入房間
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#111b38]/80 p-4 lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <Swords className="h-4 w-4 text-[#4fd1c2]" />
              目前公開對戰房間 ({rooms.length})
            </h2>
            <span className="text-xs text-slate-400">即時同步更新</span>
          </div>

          {rooms.length === 0 ? (
            <div className="flex h-64 flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 text-slate-400">
              <Users className="mb-2 h-8 w-8 text-slate-600" />
              <p className="text-sm">目前廣場還沒有房間，快在左側建立一個吧！</p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {rooms.map((r) => (
                <div
                  key={r.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 hover:border-slate-700"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-100">{r.name}</span>
                      {r.hasPassword && <Lock className="h-3.5 w-3.5 text-amber-400" />}
                      <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                        #{r.id}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-400">
                      房主：{r.hostName} · 人數：{r.playerCount} / {r.maxPlayers}
                      {(r.spectatorCount ?? 0) > 0 ? ` · 觀戰：${r.spectatorCount}` : ''} · 狀態：
                      {r.status === 'WAITING' ? '等待中' : r.status === 'PLAYING' ? '對戰中' : '已結束'}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    {r.status === 'WAITING' && r.playerCount < r.maxPlayers && (
                      <button
                        onClick={() => {
                          if (r.hasPassword) {
                            const pwd = window.prompt('請輸入房間密碼：') ?? '';
                            handleJoinRoom(r.id, pwd);
                          } else {
                            handleJoinRoom(r.id);
                          }
                        }}
                        className="rounded-lg bg-[#2f9c8f] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#38b2a3]"
                      >
                        {r.hasPassword ? '密碼加入' : '⚔️ 直接加入'}
                      </button>
                    )}
                    <button
                      onClick={() => {
                        if (r.hasPassword) {
                          const pwd = window.prompt('請輸入房間密碼以觀戰：') ?? '';
                          handleSpectateRoom(r.id, pwd);
                        } else {
                          handleSpectateRoom(r.id);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/25"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      觀戰
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
