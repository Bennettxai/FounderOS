import { queryOptions, useQuery } from '@tanstack/react-query';
import type { CanvasGroup, CanvasWindow, KindsRegistry, SpaceSettings } from '@/canvas/types';
import type { LiveBudgets } from '@/canvas/lod/budgets';
import { canvasJSON, jsonBody } from './http';

/** C's REST reads and writes for the Work page (docs/founderos/openapi/canvas.yaml). Query keys start with 'canvas'. */

export type Space = {
  id: string;
  workspace_id: string;
  name: string;
  seq: number;
  settings: SpaceSettings;
  limits: { max_windows: number };
  default: boolean;
  owner_user_id: string;
  created_at: string;
  updated_at: string;
};
export type SpaceState = { seq: number; windows: CanvasWindow[]; groups: CanvasGroup[] };
export type CanvasConfig = { budgets: LiveBudgets; max_windows: number; budgets_overridden: boolean };
export type View = 'space' | 'grid' | 'focus' | 'chat';
export type Viewport = { space_id: string; user_id: string; x: number; y: number; zoom: number; view: View; focus_window_id: string | null };
export type LayoutWindow = { window_id: string; rect: { x: number; y: number; w: number; h: number }; state: CanvasWindow['state']; z: string };
export type Layout = { id: string; space_id: string; name: string; windows: LayoutWindow[]; created_by: { kind: string; id: string }; updated_at: string };
export type Widget = { key: string; label: string; default: { w: number; h: number }; needs: string[] };
export type TableSource = {
  key: string;
  label: string;
  endpoint: string;
  query?: string;
  rows: string;
  columns: { key: string; label: string }[];
  module: string;
  min_role: string;
  guest_safe: boolean;
};

export const canvasKeys = {
  all: ['canvas'] as const,
  config: ['canvas', 'config'] as const,
  kinds: ['canvas', 'kinds'] as const,
  widgets: ['canvas', 'widgets'] as const,
  spaces: ['canvas', 'spaces'] as const,
  defaultSpace: ['canvas', 'spaces', 'default'] as const,
  state: (id: string) => ['canvas', 'space', id, 'state'] as const,
  viewport: (id: string) => ['canvas', 'space', id, 'viewport'] as const,
  layouts: (id: string) => ['canvas', 'space', id, 'layouts'] as const,
  trash: (id: string) => ['canvas', 'space', id, 'trash'] as const,
  tables: ['canvas', 'tables'] as const,
};

const HOUR = 60 * 60_000;

export const configQuery = queryOptions({ queryKey: canvasKeys.config, queryFn: () => canvasJSON<CanvasConfig>('/config'), staleTime: HOUR });
export const kindsQuery = queryOptions({ queryKey: canvasKeys.kinds, queryFn: () => canvasJSON<KindsRegistry>('/kinds'), staleTime: HOUR });
export const widgetsQuery = queryOptions({ queryKey: canvasKeys.widgets, queryFn: () => canvasJSON<{ widgets: Widget[] }>('/widgets'), staleTime: 5 * 60_000 });
export const spacesQuery = queryOptions({ queryKey: canvasKeys.spaces, queryFn: () => canvasJSON<{ spaces: Space[] }>('/spaces') });
export const defaultSpaceQuery = queryOptions({ queryKey: canvasKeys.defaultSpace, queryFn: () => canvasJSON<Space>('/spaces/default'), staleTime: HOUR });
export const tableSourcesQuery = queryOptions({ queryKey: canvasKeys.tables, queryFn: () => canvasJSON<{ sources: TableSource[] }>('/tables/sources'), staleTime: HOUR });

/** The state is read once per mount; after that the transport keeps it (never refetched behind the engine's back). */
export const stateQuery = (id: string) => queryOptions({ queryKey: canvasKeys.state(id), queryFn: () => canvasJSON<SpaceState>(`/${id}/state`), staleTime: Infinity, gcTime: 0 });
export const viewportQuery = (id: string) => queryOptions({ queryKey: canvasKeys.viewport(id), queryFn: () => canvasJSON<Viewport>(`/${id}/viewport`), staleTime: Infinity, gcTime: 0 });
export const layoutsQuery = (id: string) => queryOptions({ queryKey: canvasKeys.layouts(id), queryFn: () => canvasJSON<{ layouts: Layout[] }>(`/${id}/layouts`) });
export const trashQuery = (id: string) => queryOptions({ queryKey: canvasKeys.trash(id), queryFn: () => canvasJSON<{ windows: CanvasWindow[] }>(`/${id}/trash`) });

export const useSpaces = () => useQuery(spacesQuery);
export const useLayouts = (id: string) => useQuery(layoutsQuery(id));
export const useWidgets = () => useQuery(widgetsQuery);
export const useTableSources = () => useQuery(tableSourcesQuery);

export const createSpace = (name: string) => canvasJSON<Space>('/spaces', { method: 'POST', body: jsonBody({ name }) });
export const renameSpace = (id: string, name: string) => canvasJSON<Space>(`/${id}`, { method: 'PATCH', body: jsonBody({ name }) });
export const deleteSpace = (id: string) => canvasJSON<void>(`/${id}`, { method: 'DELETE' });
export const putViewport = (id: string, v: Omit<Viewport, 'space_id' | 'user_id'>) => canvasJSON<void>(`/${id}/viewport`, { method: 'PUT', body: jsonBody(v) });
export const saveLayout = (id: string, name: string) => canvasJSON<Layout>(`/${id}/layouts`, { method: 'POST', body: jsonBody({ name }) });
export const renameLayout = (id: string, lid: string, name: string) => canvasJSON<Layout>(`/${id}/layouts/${lid}`, { method: 'PATCH', body: jsonBody({ name }) });
export const deleteLayout = (id: string, lid: string) => canvasJSON<void>(`/${id}/layouts/${lid}`, { method: 'DELETE' });
export const applyLayout = (id: string, lid: string) => canvasJSON<{ op_id: string; seq: number }>(`/${id}/layouts/${lid}/apply`, { method: 'POST' });
