// 流量画布的“编辑路由”：左边规则集，右边 Profile，拉一条线 = 让这个 Profile 勾选这个规则集。
// 只是换一种方式改 Profile 的 ruleset_ids，后端和配置文件都不变。
import { useMemo, useState } from "react";
import {
  Background,
  BaseEdge,
  Connection,
  Controls,
  Edge,
  EdgeLabelRenderer,
  EdgeProps,
  getBezierPath,
  Node,
  Position,
  ReactFlow,
} from "@xyflow/react";
import { useRules } from "../store/rules";
import { useProfiles } from "../store/profiles";
import { useStatus } from "../store/status";
import { useApp } from "../store/app";
import { T } from "../lib/text";
import { buildRoutes, ROUTE_DIRECT, RouteLink, toggleRoute } from "../lib/flow";
import * as ipc from "../lib/ipc";
import Icon from "../components/Icon";

const L = T.canvasPage.edit;
const ROW = 62;
const SET_X = 0;
const EXIT_X = 420;

interface RouteEdgeData extends Record<string, unknown> {
  link: RouteLink;
  picked: boolean;
  busy: boolean;
  onRemove: (link: RouteLink) => void;
}

/** 一条路由线；点一下选中后，中间出现 × 可以断开（全部同时显示会挤在一起）。 */
function RouteEdge(props: EdgeProps<Edge<RouteEdgeData>>) {
  const { sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data } = props;
  const [path, x, y] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const link = data?.link;
  return (
    <>
      <BaseEdge path={path} style={props.style} interactionWidth={24} />
      {data?.picked && link?.profileId && (
        <EdgeLabelRenderer>
          <div className="route-edge-label nodrag nopan" style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}>
            <button className="route-remove" title={L.remove} aria-label={L.remove} disabled={data.busy} onClick={() => data.onRemove(link)}>
              <Icon name="x" size={12} />
              {L.remove}
            </button>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const edgeTypes = { route: RouteEdge };

export default function RouteEditor() {
  const rulesets = useRules((s) => s.rulesets);
  const { view, run } = useProfiles();
  const connected = useStatus((s) => s.status.state === "connected");
  const markStale = useStatus((s) => s.markStale);
  const setPage = useApp((s) => s.setPage);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // 点中的线（中间显示“断开”）。
  const [picked, setPicked] = useState<string | null>(null);

  const graph = useMemo(() => buildRoutes((rulesets ?? []).map((r) => r.ruleset), view), [rulesets, view]);

  const save = async (profileId: string, setId: string, on: boolean) => {
    const entry = graph.exits.find((e) => e.profile.id === profileId);
    if (!entry || busy) return;
    const next = toggleRoute(entry.profile, setId, on);
    if (!next) return;
    setBusy(true);
    setError(null);
    // 不带 secrets = 凭据管理器里的密码 / 私钥保持不变。
    const err = await run(async () => (await ipc.saveProfile(next)).view);
    setBusy(false);
    if (err) return setError(err);
    setPicked(null);
    if (entry.role === "idle") setNote(L.idleNote);
    else markStale();
  };

  const nodes = useMemo(() => {
    const tallest = Math.max(graph.sets.length, graph.exits.length + 1, 1);
    const top = (n: number) => ((tallest - n) * ROW) / 2;
    const out: Node[] = graph.sets.map((s, i) => ({
      id: s.id,
      position: { x: SET_X, y: top(graph.sets.length) + i * ROW },
      data: {
        label: (
          <div title={s.ruleset.name}>
            <div className="flow-label">{s.ruleset.name}</div>
            <div className="flow-sub">{!s.ruleset.enabled ? L.off : s.via ? L.routed(s.via.name) : L.direct}</div>
          </div>
        ),
      },
      className: `flow-node route-node rule ${s.via && s.ruleset.enabled ? "vpn" : "direct"}${s.ruleset.enabled ? "" : " off"}`,
      sourcePosition: Position.Right,
      type: "input",
      draggable: false,
      selectable: false,
      connectable: !busy,
    }));
    const exitCount = graph.exits.length + 1;
    graph.exits.forEach((e, i) =>
      out.push({
        id: e.id,
        position: { x: EXIT_X, y: top(exitCount) + i * ROW },
        data: {
          label: (
            <div title={e.profile.name}>
              <div className="flow-label">{e.profile.name}</div>
              <div className="flow-sub">
                {L.roles[e.role]} · {T.profile.types[e.profile.type]}
              </div>
            </div>
          ),
        },
        className: `flow-node route-node exit ${e.role === "idle" ? "direct idle" : "vpn"}`,
        targetPosition: Position.Left,
        type: "output",
        draggable: false,
        selectable: false,
        connectable: !busy,
      }),
    );
    out.push({
      id: ROUTE_DIRECT,
      position: { x: EXIT_X, y: top(exitCount) + graph.exits.length * ROW },
      data: {
        label: (
          <div title={L.directSub}>
            <div className="flow-label">{L.directNode}</div>
            <div className="flow-sub">{L.directSub}</div>
          </div>
        ),
      },
      className: "flow-node route-node exit direct",
      targetPosition: Position.Left,
      type: "output",
      draggable: false,
      selectable: false,
      connectable: false,
    });
    return out;
  }, [graph, busy]);

  const edges = useMemo<Edge<RouteEdgeData>[]>(
    () =>
      graph.links.map((link) => ({
        id: link.id,
        source: link.source,
        target: link.target,
        type: "route",
        animated: link.live,
        selectable: false,
        className: `flow-edge route-edge${link.live ? " vpn" : ""}${link.profileId ? "" : " to-direct"}${link.id === picked ? " picked" : ""}`,
        style: { strokeWidth: link.live ? 2 : 1 },
        data: { link, picked: link.id === picked, busy, onRemove: (l: RouteLink) => l.profileId && save(l.profileId, l.setId, false) },
      })),
    // save 只读 graph 和 busy，跟着它们变就够了。
    [graph, busy, picked],
  );

  const parse = (c: Connection | Edge) => ({
    setId: c.source?.startsWith("s:") ? c.source.slice(2) : null,
    profileId: c.target?.startsWith("p:") ? c.target.slice(2) : null,
  });
  const valid = (c: Connection | Edge) => {
    const { setId, profileId } = parse(c);
    return !!setId && !!profileId && !graph.links.some((l) => l.setId === setId && l.profileId === profileId);
  };

  if (!rulesets || !view) return null;
  if (graph.sets.length === 0 || graph.exits.length === 0) {
    const noSets = graph.sets.length === 0;
    return (
      <div className="canvas-wrap route-empty">
        <p className="muted">{noSets ? L.noSets : L.noProfiles}</p>
        <button className="btn small" onClick={() => setPage(noSets ? "rules" : "profiles")}>
          <Icon name={noSets ? "rules" : "profiles"} />
          {noSets ? L.toRules : L.toProfiles}
        </button>
      </div>
    );
  }

  return (
    <>
      <p className="muted small route-hint">
        {L.hint}
        {!connected && ` ${L.notConnectedHint}`}
        {busy && ` ${L.saving}`}
      </p>
      {error && <div className="banner bad">{error}</div>}
      {note && (
        <div className="banner warn small row">
          <span>{note}</span>
          <button className="icon-btn small" title={T.about.close} aria-label={T.about.close} onClick={() => setNote(null)}>
            <Icon name="x" size={14} />
          </button>
        </div>
      )}
      <div className="canvas-wrap route-wrap">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={{ padding: 0.15 }}
          nodesDraggable={false}
          nodesConnectable={!busy}
          elementsSelectable={false}
          onEdgeClick={(_, e) => setPicked((cur) => (cur === e.id || !e.id.includes("->p:") ? null : e.id))}
          onPaneClick={() => setPicked(null)}
          isValidConnection={valid}
          onConnect={(c) => {
            const { setId, profileId } = parse(c);
            if (setId && profileId && valid(c)) save(profileId, setId, true);
          }}
          connectionLineStyle={{ strokeWidth: 2 }}
          deleteKeyCode={null}
          minZoom={0.3}
          maxZoom={2}
        >
          <Background gap={24} size={1} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </>
  );
}
