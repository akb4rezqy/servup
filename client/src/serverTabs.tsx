import type { ReactNode } from 'react';
import {
  ActivityIcon,
  BoxIcon,
  ClockIcon,
  CpuIcon,
  DatabaseIcon,
  DiskIcon,
  FolderIcon,
  GaugeIcon,
  GlobeIcon,
  GridIcon,
  LayersIcon,
  ListIcon,
  PlugIcon,
  TerminalIcon,
} from './components/icons';

export type ServerTab =
  | 'Overview'
  | 'Monitoring'
  | 'Logs'
  | 'Terminal'
  | 'Files'
  | 'Apps'
  | 'Docker'
  | 'Databases'
  | 'Services'
  | 'Processes'
  | 'Cron'
  | 'Disk'
  | 'Nginx'
  | 'Ports';

interface ServerTabGroup {
  label: string;
  tabs: Array<{ name: ServerTab; icon: ReactNode }>;
}

export const SERVER_TAB_GROUPS: ServerTabGroup[] = [
  {
    label: 'Observe',
    tabs: [
      { name: 'Overview', icon: <GaugeIcon size={16} /> },
      { name: 'Monitoring', icon: <ActivityIcon size={16} /> },
      { name: 'Logs', icon: <ListIcon size={16} /> },
    ],
  },
  {
    label: 'Access',
    tabs: [
      { name: 'Terminal', icon: <TerminalIcon size={16} /> },
      { name: 'Files', icon: <FolderIcon size={16} /> },
    ],
  },
  {
    label: 'Workloads',
    tabs: [
      { name: 'Apps', icon: <GridIcon size={16} /> },
      { name: 'Docker', icon: <BoxIcon size={16} /> },
      { name: 'Databases', icon: <DatabaseIcon size={16} /> },
    ],
  },
  {
    label: 'System',
    tabs: [
      { name: 'Services', icon: <LayersIcon size={16} /> },
      { name: 'Processes', icon: <CpuIcon size={16} /> },
      { name: 'Cron', icon: <ClockIcon size={16} /> },
      { name: 'Disk', icon: <DiskIcon size={16} /> },
    ],
  },
  {
    label: 'Network',
    tabs: [
      { name: 'Nginx', icon: <GlobeIcon size={16} /> },
      { name: 'Ports', icon: <PlugIcon size={16} /> },
    ],
  },
];
