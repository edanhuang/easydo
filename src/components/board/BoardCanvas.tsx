import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { ChevronRight, Minus, Plus } from "lucide-react";
import {
  CANVAS_CARD_WIDTH,
  CANVAS_GAP,
  CANVAS_MIN_CARD_HEIGHT,
  CANVAS_MIN_CARD_WIDTH,
  CANVAS_ORIGIN,
  canvasCardWidth,
  estimateCanvasCardHeight,
  visibleChecklistRowCount,
  placeUnpositionedTodos,
  snapToCanvasGrid,
  todosInsideCanvasRect,
  type CanvasRect,
} from "@/lib/canvasLayout";
import {
  CANVAS_MAX_ZOOM,
  CANVAS_MIN_ZOOM,
  clampCamera,
  zoomCameraAt,
  type CanvasBounds,
  type CanvasCamera,
} from "@/lib/canvasCamera";
import { BotAvatar, UnreadBadge } from "@/components/bots/BotAvatar";
import { useBotActivity } from "@/components/bots/BotActivity";
import { fmtPoint, logCanvas, shortId } from "@/lib/canvasLog";
import { cn } from "@/lib/utils";
import type { CanvasPosition, Todo, TodoPriority } from "../../types";
import { ReminderBadge } from "./ReminderBadge";
import { TodoCard } from "./TodoCard";

const DRAG_THRESHOLD = 4;
// 鼠标离开卡片后等一会儿再收起：划过头一点或斜着去够角上的手柄时，卡片不会立刻缩回去
export const CARD_COLLAPSE_DELAY = 100;
const GRID_STEP = 20;
// 触控板捏合一次的滚动量很小，按指数换算成缩放倍数；鼠标 Ctrl+滚轮一格量很大，先截断
const PINCH_ZOOM_SPEED = 0.01;
const PINCH_DELTA_LIMIT = 50;
const GRID_VARIABLES = ["--dot-grid-size", "--dot-grid-x", "--dot-grid-y"];

// WebKit 的触控板捏合手势事件，标准 DOM 类型里没有
interface WebKitGestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

interface BoardCanvasProps {
  todos: Todo[];
  suspendedTodos: Todo[];
  positions: Map<string, CanvasPosition>;
  positionsReady: boolean;
  selectedTodoId: string | null;
  editingTodoId: string | null;
  editingDetail: string;
  editingError: string | null;
  onSelectTodo: (id: string) => void;
  onStartEditingTodo: (id: string) => void;
  onChangeEditingDetail: (value: string) => void;
  onSaveEditingTodo: () => void;
  onBlurEditingTodo: () => void;
  onCancelEditingTodo: () => void;
  onToggleTodoChecklistLine: (id: string, lineIndex: number) => void;
  onCompleteTodo: (id: string) => void;
  onReopenTodo: (id: string) => void;
  onArchiveTodo: (id: string) => void;
  onSetTodoPriority: (id: string, priority: TodoPriority) => void;
  onSetTodoSuspended: (id: string, suspended: boolean) => void;
  now?: Date;
  onOpenTodoReminder?: (id: string) => void;
  onClearTodoReminder?: (id: string) => void;
  onPlaceTodos: (positions: CanvasPosition[]) => void;
  /** 双击空白处写好的新卡片：内容非空时在该位置新建 Todo */
  onCreateTodoAt: (detail: string, x: number, y: number) => void;
  /** 已挂起不在画布里看：切回列表并展开已挂起区 */
  onShowSuspended: () => void;
}

type ResizeDirection = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

const RESIZE_HANDLES: Array<{ direction: ResizeDirection; className: string }> = [
  { direction: "n", className: "left-2 right-2 top-0 h-2 -translate-y-1/2 cursor-ns-resize" },
  { direction: "s", className: "bottom-0 left-2 right-2 h-2 translate-y-1/2 cursor-ns-resize" },
  { direction: "e", className: "bottom-2 right-0 top-2 w-2 translate-x-1/2 cursor-ew-resize" },
  { direction: "w", className: "bottom-2 left-0 top-2 w-2 -translate-x-1/2 cursor-ew-resize" },
  { direction: "ne", className: "right-0 top-0 size-4 -translate-y-1/2 translate-x-1/2 cursor-nesw-resize" },
  { direction: "nw", className: "left-0 top-0 size-4 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize" },
  { direction: "se", className: "bottom-0 right-0 size-4 translate-x-1/2 translate-y-1/2 cursor-nwse-resize" },
  { direction: "sw", className: "bottom-0 left-0 size-4 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize" },
];

interface CardRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// startX、startY 都是按下时指针所在的世界坐标，拖动中途平移或缩放画布也不会错位
interface ResizeState {
  todoId: string;
  direction: ResizeDirection;
  pointerId: number;
  startX: number;
  startY: number;
  origin: CardRect;
}

interface DragState {
  todoId: string;
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  // 一起移动的卡片（含按住的这张）和各自按下时的位置；没有框选时只有按住的这张
  group: Array<{ todoId: string; originX: number; originY: number }>;
  moved: boolean;
  // 卡片当前所在的世界坐标，只给排查日志用
  lastX: number;
  lastY: number;
}

// 框选：startX、startY 是按下时的世界坐标
interface MarqueeState {
  pointerId: number;
  startX: number;
  startY: number;
  moved: boolean;
}

export function BoardCanvas({
  todos,
  suspendedTodos,
  positions,
  positionsReady,
  selectedTodoId,
  editingTodoId,
  editingDetail,
  editingError,
  onSelectTodo,
  onStartEditingTodo,
  onChangeEditingDetail,
  onSaveEditingTodo,
  onBlurEditingTodo,
  onCancelEditingTodo,
  onToggleTodoChecklistLine,
  onCompleteTodo,
  onReopenTodo,
  onArchiveTodo,
  onSetTodoPriority,
  onSetTodoSuspended,
  now = new Date(),
  onOpenTodoReminder,
  onClearTodoReminder,
  onPlaceTodos,
  onCreateTodoAt,
  onShowSuspended,
}: BoardCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  // 拖动被中途作废后，记下来看随后的松手落在哪里
  const abortedDragRef = useRef<string | null>(null);
  // todoId 是按住的那张，todoIds 是跟着一起动的所有卡片
  const [dragOffset, setDragOffset] = useState<{ todoId: string; todoIds: Set<string>; dx: number; dy: number } | null>(
    null,
  );
  const marqueeRef = useRef<MarqueeState | null>(null);
  const [marquee, setMarquee] = useState<CanvasRect | null>(null);
  // 框选出来的卡片；和 BoardPage 的单选各管各的，拖动其中一张时整组一起走
  const [groupSelection, setGroupSelection] = useState<Set<string>>(() => new Set());
  const resizeRef = useRef<ResizeState | null>(null);
  // vertical：拉的是上下边或角，拉伸中卡片高度就是指针给的高度，放不下的内容先裁掉
  const [liveRect, setLiveRect] = useState<(CardRect & { todoId: string; vertical: boolean }) | null>(null);
  // 平移每帧都在变，直接改 DOM 不走 React 渲染；zoom 单独存一份给按钮和比例显示用
  const cameraRef = useRef<CanvasCamera>({ x: 0, y: 0, zoom: 1 });
  const [zoom, setZoom] = useState(1);
  const [draft, setDraft] = useState<{ x: number; y: number } | null>(null);
  // 悬停展开的卡片；同一时间只展开一张，进入别的卡片时上一张立刻收起
  const [hoveredTodoId, setHoveredTodoId] = useState<string | null>(null);
  const collapseTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (collapseTimerRef.current !== null) {
        window.clearTimeout(collapseTimerRef.current);
      }
    },
    [],
  );

  // 按在卡片以外的任何地方都取消框选；按在卡片上由卡片自己决定
  useEffect(() => {
    function clearGroupSelectionOutsideCards(event: PointerEvent) {
      if (event.target instanceof Element && event.target.closest("[data-canvas-item]")) {
        return;
      }
      setGroupSelection((current) => (current.size === 0 ? current : new Set()));
    }
    window.addEventListener("pointerdown", clearGroupSelectionOutsideCards, true);
    return () => window.removeEventListener("pointerdown", clearGroupSelectionOutsideCards, true);
  }, []);

  // 还没有位置的 Todo 从左上角开始自动排开，并立即保存，之后位置固定
  useLayoutEffect(() => {
    if (!positionsReady || todos.every((todo) => positions.has(todo.id))) {
      return;
    }
    const width = viewportRef.current?.clientWidth ?? 0;
    const columns = width > 0 ? Math.floor((width / zoom - CANVAS_ORIGIN) / (CANVAS_CARD_WIDTH + CANVAS_GAP)) : 4;
    const placements = placeUnpositionedTodos(todos, positions, columns);
    if (placements.length > 0) {
      onPlaceTodos(placements);
    }
  }, [todos, positions, positionsReady, zoom, onPlaceTodos]);

  // 所有卡片（含正在写的草稿）的外接矩形，平移不能离它太远
  const bounds = useMemo<CanvasBounds | null>(() => {
    const rects: CardRect[] = [];
    for (const todo of todos) {
      const position = positions.get(todo.id);
      if (position) {
        rects.push({
          x: position.x,
          y: position.y,
          width: canvasCardWidth(position),
          height: estimateCanvasCardHeight(todo, position),
        });
      }
    }
    if (draft) {
      rects.push({ x: draft.x, y: draft.y, width: CANVAS_CARD_WIDTH, height: CANVAS_MIN_CARD_HEIGHT });
    }
    if (rects.length === 0) {
      return null;
    }
    return {
      minX: Math.min(...rects.map((rect) => rect.x)),
      minY: Math.min(...rects.map((rect) => rect.y)),
      maxX: Math.max(...rects.map((rect) => rect.x + rect.width)),
      maxY: Math.max(...rects.map((rect) => rect.y + rect.height)),
    };
  }, [todos, positions, draft]);
  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;

  // 卡片层按相机平移缩放；点阵背景（含输入框那一条）跟着一起动
  const applyCamera = useCallback(() => {
    const camera = cameraRef.current;
    if (worldRef.current) {
      worldRef.current.style.transform = `scale(${camera.zoom}) translate(${-camera.x}px, ${-camera.y}px)`;
    }
    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }
    const rect = viewport.getBoundingClientRect();
    // 缩得很小时点阵太密，间距翻倍
    let step = GRID_STEP * camera.zoom;
    while (step < GRID_STEP / 2) {
      step *= 2;
    }
    const root = document.documentElement.style;
    root.setProperty("--dot-grid-size", `${step}px`);
    root.setProperty("--dot-grid-x", `${rect.left - camera.x * camera.zoom}px`);
    root.setProperty("--dot-grid-y", `${rect.top - camera.y * camera.zoom}px`);
  }, []);

  const setCamera = useCallback(
    (next: CanvasCamera) => {
      const viewport = viewportRef.current;
      const camera = clampCamera(next, boundsRef.current, viewport?.clientWidth ?? 0, viewport?.clientHeight ?? 0);
      cameraRef.current = camera;
      applyCamera();
      setZoom(camera.zoom);
    },
    [applyCamera],
  );

  /** 视口里的屏幕坐标换成世界坐标 */
  function toWorld(clientX: number, clientY: number) {
    const rect = viewportRef.current?.getBoundingClientRect();
    const camera = cameraRef.current;
    return {
      x: camera.x + (clientX - (rect?.left ?? 0)) / camera.zoom,
      y: camera.y + (clientY - (rect?.top ?? 0)) / camera.zoom,
    };
  }

  // 每次渲染后卡片层可能是新挂上的，重新套一次相机
  useLayoutEffect(() => {
    applyCamera();
  });

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || typeof ResizeObserver === "undefined") {
      return;
    }
    // 窗口缩放、侧栏展开收起都会挪动视口，点阵的锚点要跟着重算
    const observer = new ResizeObserver(() => applyCamera());
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [applyCamera]);

  useEffect(
    () => () => {
      for (const name of GRID_VARIABLES) {
        document.documentElement.style.removeProperty(name);
      }
    },
    [],
  );

  // 两指滑动平移，捏合缩放；WebKit 捏合发 gesture 事件，Chromium 发按住 Ctrl 的滚轮事件，两种都接
  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    let gestureStartZoom: number | null = null;

    function anchorOf(clientX: number, clientY: number) {
      const rect = viewportRef.current?.getBoundingClientRect();
      return { x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) };
    }

    function handleWheel(event: WheelEvent) {
      event.preventDefault();
      const camera = cameraRef.current;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? container!.clientHeight : 1;
      if (event.ctrlKey) {
        if (gestureStartZoom !== null) {
          return;
        }
        const delta = Math.max(-PINCH_DELTA_LIMIT, Math.min(PINCH_DELTA_LIMIT, event.deltaY * unit));
        const anchor = anchorOf(event.clientX, event.clientY);
        setCamera(zoomCameraAt(camera, camera.zoom * Math.exp(-delta * PINCH_ZOOM_SPEED), anchor.x, anchor.y));
        return;
      }
      let dx = event.deltaX * unit;
      let dy = event.deltaY * unit;
      // 普通鼠标按住 Shift 滚动横向移动
      if (event.shiftKey && dx === 0) {
        dx = dy;
        dy = 0;
      }
      setCamera({ ...camera, x: camera.x + dx / camera.zoom, y: camera.y + dy / camera.zoom });
    }

    function handleGestureStart(event: Event) {
      event.preventDefault();
      gestureStartZoom = cameraRef.current.zoom;
    }

    function handleGestureChange(event: Event) {
      event.preventDefault();
      const gesture = event as WebKitGestureEvent;
      if (gestureStartZoom === null) {
        return;
      }
      const anchor = anchorOf(gesture.clientX, gesture.clientY);
      setCamera(zoomCameraAt(cameraRef.current, gestureStartZoom * gesture.scale, anchor.x, anchor.y));
    }

    function handleGestureEnd(event: Event) {
      event.preventDefault();
      gestureStartZoom = null;
    }

    container.addEventListener("wheel", handleWheel, { passive: false });
    container.addEventListener("gesturestart", handleGestureStart);
    container.addEventListener("gesturechange", handleGestureChange);
    container.addEventListener("gestureend", handleGestureEnd);
    return () => {
      container.removeEventListener("wheel", handleWheel);
      container.removeEventListener("gesturestart", handleGestureStart);
      container.removeEventListener("gesturechange", handleGestureChange);
      container.removeEventListener("gestureend", handleGestureEnd);
    };
  }, [setCamera]);

  // 双击画布空白处，在双击位置放一张空白卡片直接输入
  function handleViewportDoubleClick(event: ReactMouseEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest("[data-canvas-item], [data-canvas-draft]")) {
      return;
    }
    const point = toWorld(event.clientX, event.clientY);
    // 让光标落在卡片左上角附近，而不是卡片外
    setDraft({ x: snapToCanvasGrid(point.x - 12), y: snapToCanvasGrid(point.y - 12) });
  }

  function commitDraft(value: string) {
    const current = draft;
    setDraft(null);
    const detail = value.trim();
    if (current && detail) {
      onCreateTodoAt(detail, current.x, current.y);
    }
  }

  function cancelCollapse() {
    if (collapseTimerRef.current !== null) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
  }

  function handleCardEnter(todoId: string) {
    cancelCollapse();
    setHoveredTodoId(todoId);
  }

  function scheduleCollapse(todoId: string) {
    cancelCollapse();
    collapseTimerRef.current = window.setTimeout(() => {
      collapseTimerRef.current = null;
      setHoveredTodoId((current) => (current === todoId ? null : current));
    }, CARD_COLLAPSE_DELAY);
  }

  function handleCardLeave(todoId: string) {
    // 拖动或缩放中保持展开，松手后再按指针位置决定
    const drag = dragRef.current;
    if ((drag?.todoId === todoId && drag.moved) || resizeRef.current?.todoId === todoId) {
      return;
    }
    scheduleCollapse(todoId);
  }

  // 拖动、缩放松手时指针可能已经在卡片外，而捕获期间收不到离开事件，这里补一次判断
  function collapseUnlessPointerInside(todoId: string, clientX: number, clientY: number) {
    const under = document.elementFromPoint?.(clientX, clientY);
    const item = under instanceof Element ? under.closest("[data-canvas-item]") : null;
    if (item?.getAttribute("data-canvas-item") !== todoId) {
      scheduleCollapse(todoId);
    }
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>, todo: Todo) {
    if (event.button !== 0 || editingTodoId === todo.id) {
      return;
    }
    const target = event.target as HTMLElement;
    if (target.closest("button, textarea, input, a, [data-checklist-line], [data-resize-handle]")) {
      return;
    }
    const position = positions.get(todo.id);
    if (!position) {
      return;
    }
    // 按住框选里的卡片整组一起拖；按住框选外的卡片先取消框选，只拖这一张
    const inGroup = groupSelection.has(todo.id);
    if (!inGroup && groupSelection.size > 0) {
      setGroupSelection(new Set());
    }
    const group = (inGroup ? todos.filter((item) => groupSelection.has(item.id)) : [todo]).flatMap((item) => {
      const origin = positions.get(item.id);
      return origin ? [{ todoId: item.id, originX: origin.x, originY: origin.y }] : [];
    });
    const start = toWorld(event.clientX, event.clientY);
    dragRef.current = {
      todoId: todo.id,
      pointerId: event.pointerId,
      startX: start.x,
      startY: start.y,
      originX: position.x,
      originY: position.y,
      group,
      moved: false,
      lastX: position.x,
      lastY: position.y,
    };
    abortedDragRef.current = null;
    logCanvas(
      `drag down todo=${shortId(todo.id)} pointer=${event.pointerType}#${event.pointerId} buttons=${event.buttons} client=${fmtPoint(event.clientX, event.clientY)} origin=${fmtPoint(position.x, position.y)} zoom=${cameraRef.current.zoom.toFixed(2)}`,
    );
    // 不在按下时捕获指针：捕获后单击/双击都会落到外层容器，卡片自己的双击编辑就收不到了
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    if (event.buttons === 0 && drag.moved) {
      // WebKit 松手时会先补一个按键为 0 的移动事件，紧接着才是 pointerup；
      // 已经起拖的卡片捕获了指针，pointerup 一定会到，这里只忽略这次移动，等松手再保存
      logCanvas(
        `drag move-buttons0-ignored todo=${shortId(drag.todoId)} pointer=${event.pointerType}#${event.pointerId} client=${fmtPoint(event.clientX, event.clientY)}`,
      );
      return;
    }
    // 还没起拖时没捕获指针，在卡片外松开鼠标收不到 pointerup，这里兜底清掉
    if (event.buttons === 0) {
      logCanvas(
        `drag abort reason=buttons0 todo=${shortId(drag.todoId)} pointer=${event.pointerType}#${event.pointerId} moved=${drag.moved} client=${fmtPoint(event.clientX, event.clientY)} at=${fmtPoint(drag.lastX, drag.lastY)} origin=${fmtPoint(drag.originX, drag.originY)}`,
      );
      abortedDragRef.current = drag.todoId;
      dragRef.current = null;
      setDragOffset(null);
      return;
    }
    const point = toWorld(event.clientX, event.clientY);
    const dx = point.x - drag.startX;
    const dy = point.y - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) {
      return;
    }
    if (!drag.moved) {
      // 真正开始拖动后再捕获，拖出卡片范围也能继续跟手
      event.currentTarget.setPointerCapture?.(event.pointerId);
      const captured = event.currentTarget.hasPointerCapture?.(event.pointerId) ?? false;
      const sameCard = event.currentTarget.dataset.canvasItem === drag.todoId;
      logCanvas(
        `drag start todo=${shortId(drag.todoId)} pointer=${event.pointerType}#${event.pointerId} buttons=${event.buttons} captured=${captured} sameCard=${sameCard} client=${fmtPoint(event.clientX, event.clientY)}`,
      );
    }
    drag.moved = true;
    drag.lastX = drag.originX + dx;
    drag.lastY = drag.originY + dy;
    setDragOffset({ todoId: drag.todoId, todoIds: new Set(drag.group.map((item) => item.todoId)), dx, dy });
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      if (abortedDragRef.current) {
        logCanvas(
          `drag up-after-abort todo=${shortId(abortedDragRef.current)} pointer=${event.pointerType}#${event.pointerId} client=${fmtPoint(event.clientX, event.clientY)}`,
        );
        abortedDragRef.current = null;
      }
      return;
    }
    dragRef.current = null;
    setDragOffset(null);
    if (!drag.moved) {
      // 单击卡片（没拖动）就是单选它，框选随之取消
      setGroupSelection((current) => (current.size === 0 ? current : new Set()));
      return;
    }
    collapseUnlessPointerInside(drag.todoId, event.clientX, event.clientY);
    const point = toWorld(event.clientX, event.clientY);
    const dx = point.x - drag.startX;
    const dy = point.y - drag.startY;
    logCanvas(
      `drag drop todo=${shortId(drag.todoId)} pointer=${event.pointerType}#${event.pointerId} client=${fmtPoint(event.clientX, event.clientY)} from=${fmtPoint(drag.originX, drag.originY)} to=${fmtPoint(snapToCanvasGrid(drag.originX + dx), snapToCanvasGrid(drag.originY + dy))} cards=${drag.group.length}`,
    );
    // 移动时保留拉伸过的宽高；整组一次保存
    onPlaceTodos(
      drag.group.map((item) => {
        const position = positions.get(item.todoId);
        return {
          todoId: item.todoId,
          x: snapToCanvasGrid(item.originX + dx),
          y: snapToCanvasGrid(item.originY + dy),
          width: position?.width ?? null,
          height: position?.height ?? null,
        };
      }),
    );
    onSelectTodo(drag.todoId);
  }

  // 在空白处按住拖动画出框选矩形，完全落在框里的卡片被选中
  function handleViewportPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || (event.target as HTMLElement).closest("[data-canvas-item], [data-canvas-draft]")) {
      return;
    }
    const start = toWorld(event.clientX, event.clientY);
    marqueeRef.current = { pointerId: event.pointerId, startX: start.x, startY: start.y, moved: false };
  }

  function handleViewportPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const state = marqueeRef.current;
    if (!state || state.pointerId !== event.pointerId) {
      return;
    }
    // 还没起框就在视口外松了手，收不到 pointerup，这里兜底清掉
    if (event.buttons === 0) {
      marqueeRef.current = null;
      setMarquee(null);
      return;
    }
    const point = toWorld(event.clientX, event.clientY);
    if (!state.moved && Math.hypot(point.x - state.startX, point.y - state.startY) < DRAG_THRESHOLD) {
      return;
    }
    if (!state.moved) {
      // 起框后捕获指针，拖出视口也能继续
      event.currentTarget.setPointerCapture?.(event.pointerId);
      state.moved = true;
    }
    const rect = {
      minX: Math.min(state.startX, point.x),
      minY: Math.min(state.startY, point.y),
      maxX: Math.max(state.startX, point.x),
      maxY: Math.max(state.startY, point.y),
    };
    setMarquee(rect);
    setGroupSelection(new Set(todosInsideCanvasRect(todos, positions, rect, measureCardHeights())));
  }

  function handleViewportPointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    if (marqueeRef.current?.pointerId !== event.pointerId) {
      return;
    }
    marqueeRef.current = null;
    setMarquee(null);
  }

  /** 卡片在屏幕上的实际高度（世界坐标），悬停展开的也按展开后的算 */
  function measureCardHeights() {
    const heights = new Map<string, number>();
    const zoomNow = cameraRef.current.zoom;
    for (const item of worldRef.current?.querySelectorAll<HTMLElement>("[data-canvas-item]") ?? []) {
      const id = item.dataset.canvasItem;
      if (id) {
        heights.set(id, item.getBoundingClientRect().height / zoomNow);
      }
    }
    return heights;
  }

  function handleResizeStart(event: ReactPointerEvent<HTMLDivElement>, todo: Todo, direction: ResizeDirection) {
    if (event.button !== 0) {
      return;
    }
    event.stopPropagation();
    const position = positions.get(todo.id);
    const card = event.currentTarget.parentElement;
    if (!position || !card) {
      return;
    }
    const start = toWorld(event.clientX, event.clientY);
    // 起点用屏幕上实际的高度：悬停展开的卡片比保存的高度高，按保存的算，边缘会落后指针一截
    const renderedHeight = card.getBoundingClientRect().height / cameraRef.current.zoom;
    resizeRef.current = {
      todoId: todo.id,
      direction,
      pointerId: event.pointerId,
      startX: start.x,
      startY: start.y,
      origin: {
        x: position.x,
        y: position.y,
        width: canvasCardWidth(position),
        height: renderedHeight > 0 ? renderedHeight : (position.height ?? CANVAS_MIN_CARD_HEIGHT),
      },
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function resizedRect(resize: ResizeState, clientX: number, clientY: number): CardRect {
    const point = toWorld(clientX, clientY);
    const dx = point.x - resize.startX;
    const dy = point.y - resize.startY;
    const { origin, direction } = resize;
    const rect = { ...origin };
    if (direction.includes("e")) {
      rect.width = Math.max(CANVAS_MIN_CARD_WIDTH, origin.width + dx);
    }
    if (direction.includes("w")) {
      rect.width = Math.max(CANVAS_MIN_CARD_WIDTH, origin.width - dx);
      rect.x = origin.x + origin.width - rect.width;
    }
    if (direction.includes("s")) {
      rect.height = Math.max(CANVAS_MIN_CARD_HEIGHT, origin.height + dy);
    }
    if (direction.includes("n")) {
      rect.height = Math.max(CANVAS_MIN_CARD_HEIGHT, origin.height - dy);
      rect.y = origin.y + origin.height - rect.height;
    }
    return rect;
  }

  function handleResizeMove(event: ReactPointerEvent<HTMLDivElement>) {
    const resize = resizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) {
      return;
    }
    event.stopPropagation();
    setLiveRect({
      todoId: resize.todoId,
      vertical: resize.direction.includes("n") || resize.direction.includes("s"),
      ...resizedRect(resize, event.clientX, event.clientY),
    });
  }

  function handleResizeEnd(event: ReactPointerEvent<HTMLDivElement>) {
    const resize = resizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) {
      return;
    }
    event.stopPropagation();
    resizeRef.current = null;
    setLiveRect(null);
    collapseUnlessPointerInside(resize.todoId, event.clientX, event.clientY);
    const rect = resizedRect(resize, event.clientX, event.clientY);
    const position = positions.get(resize.todoId);
    const horizontal = resize.direction.includes("e") || resize.direction.includes("w");
    const vertical = resize.direction.includes("n") || resize.direction.includes("s");
    onPlaceTodos([
      {
        todoId: resize.todoId,
        x: snapToCanvasGrid(rect.x),
        y: snapToCanvasGrid(rect.y),
        width: horizontal ? snapToCanvasGrid(rect.width) : (position?.width ?? null),
        height: vertical ? snapToCanvasGrid(rect.height) : (position?.height ?? null),
      },
    ]);
    onSelectTodo(resize.todoId);
  }

  // 按钮以视口中心缩放；捏合后的零碎比例先对齐到整 10%
  function zoomFromCenter(nextZoom: number) {
    const viewport = viewportRef.current;
    setCamera(
      zoomCameraAt(cameraRef.current, nextZoom, (viewport?.clientWidth ?? 0) / 2, (viewport?.clientHeight ?? 0) / 2),
    );
  }

  function changeZoom(delta: number) {
    zoomFromCenter(Math.round((cameraRef.current.zoom + delta) * 10) / 10);
  }

  function cardProps(todo: Todo) {
    return {
      todo,
      selected: todo.id === selectedTodoId,
      editing: todo.id === editingTodoId,
      editingValue: editingDetail,
      editingError: todo.id === editingTodoId ? editingError : null,
      onSortableNode: () => undefined,
      onSelect: () => onSelectTodo(todo.id),
      onStartEditing: () => onStartEditingTodo(todo.id),
      onChangeEditingValue: onChangeEditingDetail,
      onSaveEditing: onSaveEditingTodo,
      onBlurEditing: onBlurEditingTodo,
      onCancelEditing: onCancelEditingTodo,
      onToggleChecklistLine: (lineIndex: number) => onToggleTodoChecklistLine(todo.id, lineIndex),
      onComplete: () => onCompleteTodo(todo.id),
      onReopen: () => onReopenTodo(todo.id),
      onArchive: () => onArchiveTodo(todo.id),
      onSetPriority: (priority: TodoPriority) => onSetTodoPriority(todo.id, priority),
      onSetSuspended: (suspended: boolean) => onSetTodoSuspended(todo.id, suspended),
      now,
      onOpenReminder: onOpenTodoReminder ? () => onOpenTodoReminder(todo.id) : undefined,
      onClearReminder: onClearTodoReminder ? () => onClearTodoReminder(todo.id) : undefined,
    };
  }

  return (
    <div ref={containerRef} data-board-canvas className="relative min-h-0 flex-1 overflow-clip">
      {/* overflow-clip 不是滚动容器：聚焦输入框时浏览器没法偷偷滚动它，坐标只由相机决定 */}
      <div
        ref={viewportRef}
        className="absolute inset-0 overflow-clip"
        onDoubleClick={handleViewportDoubleClick}
        onPointerDown={handleViewportPointerDown}
        onPointerMove={handleViewportPointerMove}
        onPointerUp={handleViewportPointerEnd}
        onPointerCancel={handleViewportPointerEnd}
      >
        {todos.length === 0 && !draft ? (
          <div className="grid h-full select-none place-items-center text-sm text-easydo-textMuted">
            当前 View 没有 Todo，双击空白处新建
          </div>
        ) : (
          <>
            <div ref={worldRef} className="absolute left-0 top-0 origin-top-left">
              {todos.map((todo) => {
                const position = positions.get(todo.id);
                if (!position) {
                  return null;
                }
                const dragging = dragOffset?.todoIds.has(todo.id) ?? false;
                // 整组拖动时只有按住的那张展开，其余保持收起，免得互相顶开
                const grabbed = dragOffset?.todoId === todo.id;
                const resizing = liveRect?.todoId === todo.id ? liveRect : null;
                const x = resizing ? resizing.x : dragOffset && dragging ? position.x + dragOffset.dx : position.x;
                const y = resizing ? resizing.y : dragOffset && dragging ? position.y + dragOffset.dy : position.y;
                const width = resizing ? resizing.width : canvasCardWidth(position);
                const height = resizing?.vertical ? resizing.height : undefined;
                const minHeight = height === undefined ? (position.height ?? undefined) : undefined;
                const selected = todo.id === selectedTodoId;
                const marked = groupSelection.has(todo.id);
                return (
                  <div
                    key={todo.id}
                    data-canvas-item={todo.id}
                    className={cn(
                      "group/canvas-item absolute left-0 top-0 flex touch-none flex-col",
                      // 编辑中的卡片会撑高展示全部内容，放到最上层免得被别的卡片盖住
                      dragging || resizing || editingTodoId === todo.id
                        ? "z-30"
                        : selected || marked
                          ? "z-20"
                          : "z-10 hover:z-20",
                      dragging && "cursor-grabbing",
                      // 框选中的卡片描一圈和单选一样的边，但不像单选那样展开
                      marked &&
                        "after:pointer-events-none after:absolute after:inset-0 after:rounded-[4px] after:border after:border-easydo-gold",
                    )}
                    data-canvas-selected={marked || undefined}
                    style={{ width, height, minHeight, transform: `translate(${x}px, ${y}px)` }}
                    // 悬停范围是整个外层，伸出卡片的缩放手柄、Bot 标签也算在内
                    onPointerEnter={() => handleCardEnter(todo.id)}
                    onPointerLeave={() => handleCardLeave(todo.id)}
                    onPointerDown={(event) => handlePointerDown(event, todo)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={(event) => {
                      const drag = dragRef.current;
                      if (drag) {
                        logCanvas(
                          `drag abort reason=pointercancel todo=${shortId(drag.todoId)} pointer=${event.pointerType}#${event.pointerId} moved=${drag.moved} at=${fmtPoint(drag.lastX, drag.lastY)} origin=${fmtPoint(drag.originX, drag.originY)}`,
                        );
                        abortedDragRef.current = drag.todoId;
                      }
                      dragRef.current = null;
                      setDragOffset(null);
                      if (drag?.moved) {
                        collapseUnlessPointerInside(drag.todoId, event.clientX, event.clientY);
                      }
                    }}
                    onLostPointerCapture={(event) => {
                      const drag = dragRef.current;
                      // 正常松手时 dragRef 已经清掉；还在拖却丢了捕获，说明被别的东西打断了
                      if (drag?.moved && drag.pointerId === event.pointerId) {
                        logCanvas(
                          `drag lost-capture todo=${shortId(drag.todoId)} pointer=${event.pointerType}#${event.pointerId} at=${fmtPoint(drag.lastX, drag.lastY)}`,
                        );
                      }
                    }}
                  >
                    <CanvasBotTag todoId={todo.id} />
                    <div className="pointer-events-none absolute bottom-full right-0 mb-1 flex max-w-full items-center gap-1.5">
                      {todo.remindAt ? <ReminderBadge todo={todo} now={now} /> : null}
                      <span
                        data-canvas-groups
                        className={cn(
                          "truncate rounded-[3px] bg-easydo-surfaceActive text-[11px] leading-[18px] text-easydo-textSecondary transition-all duration-150",
                          todo.remindAt
                            ? "max-w-0 overflow-hidden px-0 opacity-0 group-hover/canvas-item:max-w-[140px] group-hover/canvas-item:px-1.5 group-hover/canvas-item:opacity-100"
                            : "max-w-full px-1.5 opacity-0 group-hover/canvas-item:opacity-100",
                        )}
                      >
                        {todo.groups.map((group) => group.name).join("、")}
                      </span>
                    </div>
                    <TodoCard
                      {...cardProps(todo)}
                      variant="canvas"
                      expanded={(hoveredTodoId === todo.id && !dragOffset) || grabbed || Boolean(resizing)}
                      visibleChecklistRows={visibleChecklistRowCount(
                        todo,
                        resizing ? { ...position, width: resizing.width, height: resizing.height } : position,
                      )}
                      dragging={dragging || Boolean(resizing)}
                    />
                    {editingTodoId === todo.id
                      ? null
                      : RESIZE_HANDLES.map((handle) => (
                          <div
                            key={handle.direction}
                            data-resize-handle={handle.direction}
                            className={cn("absolute z-10", handle.className)}
                            onPointerDown={(event) => handleResizeStart(event, todo, handle.direction)}
                            onPointerMove={handleResizeMove}
                            onPointerUp={handleResizeEnd}
                            onPointerCancel={(event) => {
                              const resize = resizeRef.current;
                              if (resize) {
                                logCanvas(`resize abort reason=pointercancel todo=${shortId(resize.todoId)} direction=${resize.direction}`);
                              }
                              resizeRef.current = null;
                              setLiveRect(null);
                              if (resize) {
                                collapseUnlessPointerInside(resize.todoId, event.clientX, event.clientY);
                              }
                            }}
                          />
                        ))}
                  </div>
                );
              })}
              {draft ? <CanvasDraftCard x={draft.x} y={draft.y} onCommit={commitDraft} onCancel={() => setDraft(null)} /> : null}
            </div>
            {marquee ? (
              <div
                data-canvas-marquee
                className="pointer-events-none absolute left-0 top-0 z-30 rounded-[2px] border border-[hsl(var(--easydo-gold)/0.7)] bg-[hsl(var(--easydo-gold)/0.08)]"
                style={{
                  width: (marquee.maxX - marquee.minX) * cameraRef.current.zoom,
                  height: (marquee.maxY - marquee.minY) * cameraRef.current.zoom,
                  transform: `translate(${(marquee.minX - cameraRef.current.x) * cameraRef.current.zoom}px, ${(marquee.minY - cameraRef.current.y) * cameraRef.current.zoom}px)`,
                }}
              />
            ) : null}
          </>
        )}
      </div>

      {/* 已挂起和缩放是两个独立的辅助控件：各自悬停才显出来 */}
      <div className="absolute bottom-2 right-3 z-40 flex items-center gap-3 text-xs">
        {suspendedTodos.length > 0 ? (
          <button
            type="button"
            title="在列表中查看已挂起"
            className="flex h-6 items-center gap-0.5 rounded px-1 text-easydo-textMuted opacity-60 transition duration-150 hover:text-easydo-cream hover:opacity-100 focus-visible:opacity-100"
            onClick={onShowSuspended}
          >
            <ChevronRight className="size-3.5" />
            已挂起 {suspendedTodos.length}
          </button>
        ) : null}
        <div className="flex items-center text-easydo-textMuted opacity-60 transition duration-150 hover:text-easydo-textSecondary hover:opacity-100 focus-within:opacity-100">
          <button
            type="button"
            title="缩小"
            className="grid size-6 place-items-center rounded hover:text-easydo-cream disabled:opacity-40"
            disabled={zoom <= CANVAS_MIN_ZOOM}
            onClick={() => changeZoom(-0.1)}
          >
            <Minus className="size-3.5" />
          </button>
          <button
            type="button"
            title="恢复 100%"
            className="h-6 w-10 rounded text-center tabular-nums hover:text-easydo-cream"
            onClick={() => zoomFromCenter(1)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            title="放大"
            className="grid size-6 place-items-center rounded hover:text-easydo-cream disabled:opacity-40"
            disabled={zoom >= CANVAS_MAX_ZOOM}
            onClick={() => changeZoom(0.1)}
          >
            <Plus className="size-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

/** 卡片外侧左上角：运行中的 Bot（头像 + 名字），再往右是未读信封；从左到右按优先级从小到大 */
function CanvasBotTag({ todoId }: { todoId: string }) {
  const { runningBotFor, unreadFor, openMessages } = useBotActivity();
  const bot = runningBotFor(todoId);
  const unread = unreadFor(todoId);
  if (!bot && !unread) {
    return null;
  }
  return (
    <span
      data-canvas-bot-tag
      className="pointer-events-none absolute bottom-full left-0 mb-1 flex max-w-full items-center gap-1.5 text-xs"
    >
      {bot ? (
        <span className="flex min-w-0 items-center gap-1" style={{ color: `hsl(var(--bot-${bot.color}))` }}>
          <BotAvatar color={bot.color} running />
          <span className="truncate">{bot.name}</span>
        </span>
      ) : null}
      {unread ? (
        <UnreadBadge
          className="pointer-events-auto"
          count={unread.count}
          onClick={() => openMessages({ todoId, botId: unread.botId })}
        />
      ) : null}
    </span>
  );
}

/** 双击空白处出现的新卡片：回车或失焦时保存，内容为空则直接丢弃，Esc 放弃 */
function CanvasDraftCard({
  x,
  y,
  onCommit,
  onCancel,
}: {
  x: number;
  y: number;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState("");
  const doneRef = useRef(false);
  const isComposingRef = useRef(false);

  useLayoutEffect(() => {
    textareaRef.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }
    textarea.style.height = "auto";
    textarea.style.height = `${textarea.scrollHeight}px`;
  }, [value]);

  // 回车保存后卡片卸载还会触发一次失焦，只处理第一次
  function finish(action: () => void) {
    if (doneRef.current) {
      return;
    }
    doneRef.current = true;
    action();
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (isComposingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) {
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      finish(() => onCommit(value));
    } else if (event.key === "Escape") {
      event.preventDefault();
      finish(onCancel);
    }
  }

  return (
    <div
      data-canvas-draft
      className="absolute left-0 top-0 z-30 rounded-[4px] border border-easydo-border bg-[hsl(var(--easydo-surface)/0.82)] px-2 py-1.5"
      style={{ width: CANVAS_CARD_WIDTH, transform: `translate(${x}px, ${y}px)` }}
    >
      <textarea
        ref={textareaRef}
        aria-label="新建 Todo"
        rows={1}
        value={value}
        placeholder="要做点什么"
        className="block w-full resize-none overflow-hidden bg-transparent text-sm text-easydo-cream outline-none placeholder:font-light placeholder:text-[hsl(var(--easydo-text-muted)/0.55)]"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={handleKeyDown}
        onCompositionStart={() => {
          isComposingRef.current = true;
        }}
        onCompositionEnd={() => {
          isComposingRef.current = false;
        }}
        onBlur={() => finish(() => onCommit(value))}
      />
    </div>
  );
}
