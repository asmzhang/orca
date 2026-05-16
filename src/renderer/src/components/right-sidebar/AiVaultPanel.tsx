/* eslint-disable max-lines -- Why: the panel keeps filter state, grouped rows, and restore actions together so every resume path uses the same command builder. */
import { useVirtualizer } from '@tanstack/react-virtual'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type React from 'react'
import {
  ArchiveRestore,
  Calendar,
  ChevronRight,
  Clock3,
  Copy,
  FileJson,
  FolderOpen,
  History,
  ListFilter,
  LoaderCircle,
  MoreHorizontal,
  Play,
  RefreshCw,
  Search,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { AgentIcon } from '@/lib/agent-catalog'
import { CLIENT_PLATFORM } from '@/lib/new-workspace'
import { cn } from '@/lib/utils'
import { launchAiVaultSessionInNewTab } from '@/lib/launch-ai-vault-session'
import {
  AI_VAULT_SESSION_DRAG_END_EVENT,
  AI_VAULT_SESSION_DRAG_START_EVENT,
  writeAiVaultSessionDragData
} from '@/lib/ai-vault-session-drag'
import { useAppStore } from '@/store'
import { useActiveWorktree, useRepoById } from '@/store/selectors'
import {
  agentLabel,
  filterAiVaultSessions,
  folderLabel,
  groupAiVaultSessions,
  type AiVaultSessionGroup
} from './ai-vault-session-filters'
import {
  AI_VAULT_AGENTS,
  buildAiVaultResumeCommand,
  type AiVaultAgent,
  type AiVaultGroup,
  type AiVaultListResult,
  type AiVaultScope,
  type AiVaultSession,
  type AiVaultSort
} from '../../../../shared/ai-vault-types'

const SESSION_LIMIT = 500
const VAULT_ROW_OVERSCAN = 8

type AiVaultListRow =
  | { type: 'group'; group: AiVaultSessionGroup }
  | { type: 'session'; groupKey: string; session: AiVaultSession }

export default function AiVaultPanel(): React.JSX.Element {
  const activeWorktree = useActiveWorktree()
  const activeRepo = useRepoById(activeWorktree?.repoId ?? null)
  const agentCmdOverrides = useAppStore((s) => s.settings?.agentCmdOverrides ?? {})
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<AiVaultScope>('workspace')
  const [sort, setSort] = useState<AiVaultSort>('updated')
  const [group, setGroup] = useState<AiVaultGroup>('folder')
  const [agents, setAgents] = useState<AiVaultAgent[]>([...AI_VAULT_AGENTS])
  const [sessions, setSessions] = useState<AiVaultSession[]>([])
  const [scanResult, setScanResult] = useState<AiVaultListResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())
  const refreshIdRef = useRef(0)
  const listScrollRef = useRef<HTMLDivElement>(null)

  const isRemoteWorktree = Boolean(activeRepo?.connectionId)
  const activeWorktreePath = activeWorktree?.path ?? null
  const hasAllAgentsSelected = agents.length === AI_VAULT_AGENTS.length
  const viewAdjustmentCount =
    (hasAllAgentsSelected ? 0 : 1) + (sort === 'updated' ? 0 : 1) + (group === 'folder' ? 0 : 1)

  useEffect(() => {
    if (!activeWorktreePath && scope === 'workspace') {
      setScope('all')
    }
  }, [activeWorktreePath, scope])

  const refresh = useCallback(async (args: { force?: boolean } = {}): Promise<void> => {
    const refreshId = refreshIdRef.current + 1
    refreshIdRef.current = refreshId
    setLoading(true)
    setError(null)
    try {
      const result = await window.api.aiVault.listSessions({
        limit: SESSION_LIMIT,
        force: args.force
      })
      if (refreshIdRef.current !== refreshId) {
        return
      }
      setScanResult(result)
      setSessions(result.sessions)
    } catch (err) {
      if (refreshIdRef.current === refreshId) {
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (refreshIdRef.current === refreshId) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const filteredSessions = useMemo(
    () =>
      filterAiVaultSessions(sessions, {
        query,
        agents,
        scope,
        sort,
        activeWorktreePath
      }),
    [activeWorktreePath, agents, query, scope, sessions, sort]
  )

  const groups = useMemo(
    () => groupAiVaultSessions(filteredSessions, group),
    [filteredSessions, group]
  )

  const vaultRows = useMemo(() => {
    const rows: AiVaultListRow[] = []
    for (const sessionGroup of groups) {
      rows.push({ type: 'group', group: sessionGroup })
      if (!collapsedGroups.has(sessionGroup.key)) {
        for (const session of sessionGroup.sessions) {
          rows.push({ type: 'session', groupKey: sessionGroup.key, session })
        }
      }
    }
    return rows
  }, [collapsedGroups, groups])

  const virtualizer = useVirtualizer({
    count: vaultRows.length,
    getScrollElement: () => listScrollRef.current,
    estimateSize: (index) => (vaultRows[index]?.type === 'group' ? 28 : 72),
    overscan: VAULT_ROW_OVERSCAN,
    getItemKey: (index) => {
      const row = vaultRows[index]
      if (!row) {
        return `missing:${index}`
      }
      return row.type === 'group' ? `group:${row.group.key}` : `session:${row.session.id}`
    }
  })

  const buildResumeCommand = useCallback(
    (session: AiVaultSession): string =>
      buildAiVaultResumeCommand({
        agent: session.agent,
        sessionId: session.sessionId,
        cwd: session.cwd,
        platform: CLIENT_PLATFORM,
        commandOverride: agentCmdOverrides[session.agent]
      }),
    [agentCmdOverrides]
  )

  const copyResumeCommand = useCallback(
    async (session: AiVaultSession): Promise<void> => {
      await window.api.ui.writeClipboardText(buildResumeCommand(session))
      toast.success('Resume command copied')
    },
    [buildResumeCommand]
  )

  const copyText = useCallback(async (text: string, label: string): Promise<void> => {
    await window.api.ui.writeClipboardText(text)
    toast.success(`${label} copied`)
  }, [])

  const handleResume = useCallback(
    (session: AiVaultSession): void => {
      if (!activeWorktree) {
        toast.error('Open a workspace before resuming a session.')
        return
      }
      if (isRemoteWorktree) {
        toast.error('Resume from history is only available in local workspaces.')
        return
      }
      launchAiVaultSessionInNewTab({
        agent: session.agent,
        worktreeId: activeWorktree.id,
        command: buildResumeCommand(session)
      })
      toast.success(`${agentLabel(session.agent)} session queued`)
    },
    [activeWorktree, buildResumeCommand, isRemoteWorktree]
  )

  const setAgentEnabled = useCallback((agent: AiVaultAgent, enabled: boolean) => {
    setAgents((current) => {
      if (enabled) {
        return current.includes(agent) ? current : [...current, agent]
      }
      const next = current.filter((entry) => entry !== agent)
      return next.length > 0 ? next : current
    })
  }, [])

  const resetViewOptions = useCallback(() => {
    setAgents([...AI_VAULT_AGENTS])
    setSort('updated')
    setGroup('folder')
  }, [])

  const toggleGroup = useCallback((key: string) => {
    setCollapsedGroups((current) => {
      const next = new Set(current)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  }, [])

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar">
      <div className="shrink-0 border-b border-sidebar-border px-2.5 py-2">
        <div className="flex items-center gap-2">
          <History className="size-4 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-semibold text-foreground">Session History</div>
            <div className="truncate text-[11px] text-muted-foreground">
              {scanResult
                ? `${filteredSessions.length} shown · ${sessions.length} recent`
                : 'Resume past sessions'}
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Refresh Session History"
            onClick={() => void refresh({ force: true })}
          >
            {loading ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
          </Button>
        </div>

        <div className="relative mt-2">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search sessions"
            className="h-8 pl-7 pr-7 text-xs"
          />
          {query ? (
            <button
              type="button"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              onClick={() => setQuery('')}
              aria-label="Clear search"
            >
              <X className="size-3.5" />
            </button>
          ) : null}
        </div>

        <div className="mt-2 flex items-center gap-1.5">
          <VaultScopeSwitch
            scope={scope}
            workspaceAvailable={Boolean(activeWorktreePath)}
            onScopeChange={setScope}
          />
          <VaultViewMenu
            agents={agents}
            sort={sort}
            group={group}
            adjustmentCount={viewAdjustmentCount}
            onAgentEnabledChange={setAgentEnabled}
            onSortChange={setSort}
            onGroupChange={setGroup}
            onReset={resetViewOptions}
          />
        </div>
      </div>

      {isRemoteWorktree ? (
        <div className="border-b border-sidebar-border px-3 py-2 text-[11px] leading-4 text-muted-foreground">
          Remote workspaces can browse local history. Resume actions run from local workspaces.
        </div>
      ) : null}

      {error ? (
        <div className="border-b border-sidebar-border px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      ) : null}

      {scanResult && scanResult.issues.length > 0 ? (
        <div className="border-b border-sidebar-border px-3 py-1.5 text-[11px] text-muted-foreground">
          {scanResult.issues.length} transcript{scanResult.issues.length === 1 ? '' : 's'} skipped
        </div>
      ) : null}

      <div ref={listScrollRef} className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
        {loading && sessions.length === 0 ? <SessionLoadingState /> : null}

        {!loading && sessions.length === 0 && !error ? (
          <EmptyState title="No agent sessions found" />
        ) : null}

        {sessions.length > 0 && filteredSessions.length === 0 ? (
          <EmptyState title="No sessions match the current filters" />
        ) : null}

        {vaultRows.length > 0 ? (
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const row = vaultRows[virtualRow.index]
              if (!row) {
                return null
              }
              return (
                <div
                  key={virtualRow.key}
                  ref={virtualizer.measureElement}
                  data-index={virtualRow.index}
                  className="absolute left-0 top-0 w-full"
                  style={{ transform: `translateY(${virtualRow.start}px)` }}
                >
                  {row.type === 'group' ? (
                    <VaultGroupHeader
                      group={row.group}
                      collapsed={collapsedGroups.has(row.group.key)}
                      onToggle={() => toggleGroup(row.group.key)}
                    />
                  ) : (
                    <VaultSessionRow
                      session={row.session}
                      resumeCommand={buildResumeCommand(row.session)}
                      resumeDisabled={!activeWorktree || isRemoteWorktree}
                      onResume={() => handleResume(row.session)}
                      onCopyResume={() => void copyResumeCommand(row.session)}
                      onCopyId={() => void copyText(row.session.sessionId, 'Session ID')}
                      onCopyPath={() => void copyText(row.session.filePath, 'Log path')}
                      onOpenLog={() => void window.api.shell.openFilePath(row.session.filePath)}
                      onRevealLog={() => void window.api.shell.openPath(row.session.filePath)}
                      onOpenCwd={
                        row.session.cwd
                          ? () => {
                              if (row.session.cwd) {
                                void window.api.shell.openPath(row.session.cwd)
                              }
                            }
                          : undefined
                      }
                    />
                  )}
                </div>
              )
            })}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function VaultGroupHeader({
  group,
  collapsed,
  onToggle
}: {
  group: AiVaultSessionGroup
  collapsed: boolean
  onToggle: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="flex h-6 w-full items-center gap-1 border-b border-sidebar-border bg-sidebar-accent/35 px-3 text-left text-[10px] font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
      onClick={onToggle}
    >
      <ChevronRight className={cn('size-3 transition-transform', !collapsed && 'rotate-90')} />
      <span className="min-w-0 flex-1 truncate">{group.label}</span>
      <span>{group.sessions.length}</span>
    </button>
  )
}

function SessionLoadingState(): React.JSX.Element {
  return (
    <div className="px-3 py-3" aria-busy="true">
      <div className="mb-3 flex items-center gap-2 text-[11px] text-muted-foreground">
        <LoaderCircle className="size-3.5 animate-spin" />
        <span>Scanning sessions</span>
      </div>
      <div className="space-y-3">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex items-start gap-2">
            <div className="mt-1 size-4 rounded-full bg-sidebar-accent" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="h-3 w-4/5 rounded-sm bg-sidebar-accent" />
              <div className="h-2.5 w-3/5 rounded-sm bg-sidebar-accent/75" />
              <div className="h-2.5 w-2/5 rounded-sm bg-sidebar-accent/60" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function VaultScopeSwitch({
  scope,
  workspaceAvailable,
  onScopeChange
}: {
  scope: AiVaultScope
  workspaceAvailable: boolean
  onScopeChange: (scope: AiVaultScope) => void
}): React.JSX.Element {
  return (
    <div
      role="radiogroup"
      aria-label="Session History scope"
      className="inline-flex h-7 shrink-0 items-center rounded-md border border-sidebar-border bg-sidebar-accent/20 p-0.5"
    >
      <ScopeOptionButton
        active={scope === 'workspace'}
        disabled={!workspaceAvailable}
        ariaLabel="Current workspace"
        onClick={() => onScopeChange('workspace')}
      >
        Current
      </ScopeOptionButton>
      <ScopeOptionButton active={scope === 'all'} onClick={() => onScopeChange('all')}>
        All
      </ScopeOptionButton>
    </div>
  )
}

function ScopeOptionButton({
  active,
  disabled = false,
  ariaLabel,
  onClick,
  children
}: {
  active: boolean
  disabled?: boolean
  ariaLabel?: string
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      aria-label={ariaLabel}
      disabled={disabled}
      className={cn(
        'inline-flex h-6 items-center rounded-[calc(var(--radius-md)-2px)] px-2 text-[11px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-45',
        active
          ? 'bg-sidebar-accent text-sidebar-accent-foreground shadow-xs'
          : 'text-muted-foreground hover:text-foreground'
      )}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

function VaultViewMenu({
  agents,
  sort,
  group,
  adjustmentCount,
  onAgentEnabledChange,
  onSortChange,
  onGroupChange,
  onReset
}: {
  agents: readonly AiVaultAgent[]
  sort: AiVaultSort
  group: AiVaultGroup
  adjustmentCount: number
  onAgentEnabledChange: (agent: AiVaultAgent, enabled: boolean) => void
  onSortChange: (sort: AiVaultSort) => void
  onGroupChange: (group: AiVaultGroup) => void
  onReset: () => void
}): React.JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon-xs"
          className="relative size-7 border-sidebar-border bg-sidebar-accent/35 text-foreground shadow-xs hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
          aria-label="Session History view options"
        >
          <ListFilter className="size-3.5" />
          <span className="sr-only">View options</span>
          {adjustmentCount > 0 ? (
            <span
              aria-hidden
              className="absolute -right-1 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-medium leading-none text-primary-foreground"
            >
              {adjustmentCount}
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="w-56">
        <DropdownMenuLabel>Agents</DropdownMenuLabel>
        {AI_VAULT_AGENTS.map((agent) => (
          <DropdownMenuCheckboxItem
            key={agent}
            checked={agents.includes(agent)}
            disabled={agents.length === 1 && agents.includes(agent)}
            onCheckedChange={(checked) => onAgentEnabledChange(agent, checked === true)}
            onSelect={(event) => event.preventDefault()}
          >
            <AgentIcon agent={agent} size={14} />
            {agentLabel(agent)}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Sort</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={sort}
          onValueChange={(value) => onSortChange(value as AiVaultSort)}
        >
          <DropdownMenuRadioItem value="updated">
            <Clock3 className="size-3.5" />
            Last updated
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="created">
            <Calendar className="size-3.5" />
            Created
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Group</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={group}
          onValueChange={(value) => onGroupChange(value as AiVaultGroup)}
        >
          <DropdownMenuRadioItem value="folder">
            <FolderOpen className="size-3.5" />
            Folder
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="agent">
            <ArchiveRestore className="size-3.5" />
            Agent
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        {adjustmentCount > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onReset}>Reset view</DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function EmptyState({ title }: { title: string }): React.JSX.Element {
  return (
    <div className="flex h-full flex-col items-center justify-center px-4 text-center text-muted-foreground">
      <ArchiveRestore className="mb-3 size-7 opacity-50" />
      <p className="text-sm font-medium">{title}</p>
    </div>
  )
}

function VaultSessionRow({
  session,
  resumeCommand,
  resumeDisabled,
  onResume,
  onCopyResume,
  onCopyId,
  onCopyPath,
  onOpenLog,
  onRevealLog,
  onOpenCwd
}: {
  session: AiVaultSession
  resumeCommand: string
  resumeDisabled: boolean
  onResume: () => void
  onCopyResume: () => void
  onCopyId: () => void
  onCopyPath: () => void
  onOpenLog: () => void
  onRevealLog: () => void
  onOpenCwd?: () => void
}): React.JSX.Element {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          draggable={!resumeDisabled}
          className={cn(
            'group flex min-h-[60px] w-full items-start gap-2 border-b border-sidebar-border px-3 py-2 text-left hover:bg-sidebar-accent/60',
            !resumeDisabled && 'cursor-grab active:cursor-grabbing'
          )}
          onDragStart={(event) => {
            if (resumeDisabled) {
              event.preventDefault()
              return
            }
            writeAiVaultSessionDragData(event.dataTransfer, {
              agent: session.agent,
              sessionId: session.sessionId,
              title: session.title,
              command: resumeCommand
            })
            window.dispatchEvent(new Event(AI_VAULT_SESSION_DRAG_START_EVENT))
          }}
          onDragEnd={() => {
            window.dispatchEvent(new Event(AI_VAULT_SESSION_DRAG_END_EVENT))
          }}
          onDoubleClick={() => {
            if (!resumeDisabled) {
              onResume()
            }
          }}
        >
          <div className="mt-0.5 flex size-5 shrink-0 items-center justify-center text-muted-foreground">
            <AgentIcon agent={session.agent} size={16} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <div className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
                {session.title}
              </div>
              <span className="shrink-0 text-[11px] text-muted-foreground">
                {relativeTime(session.updatedAt ?? session.modifiedAt)}
              </span>
            </div>
            <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
              <span>{agentLabel(session.agent)}</span>
              {session.model ? <span className="truncate">{session.model}</span> : null}
              {session.branch ? <span className="truncate">{session.branch}</span> : null}
              <span>{session.messageCount} msgs</span>
              {session.totalTokens > 0 ? (
                <span>{formatTokenCount(session.totalTokens)} tok</span>
              ) : null}
            </div>
            <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground/80">
              {folderLabel(session.cwd)}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1 self-center opacity-100 sm:opacity-0 sm:transition-opacity sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`Resume ${agentLabel(session.agent)} session`}
              disabled={resumeDisabled}
              onClick={(event) => {
                event.stopPropagation()
                onResume()
              }}
            >
              <Play className="size-3.5" />
            </Button>
            <SessionActionsMenu
              session={session}
              onResume={onResume}
              onCopyResume={onCopyResume}
              onCopyId={onCopyId}
              onCopyPath={onCopyPath}
              onOpenLog={onOpenLog}
              onRevealLog={onRevealLog}
              onOpenCwd={onOpenCwd}
              resumeDisabled={resumeDisabled}
            />
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem disabled={resumeDisabled} onSelect={onResume}>
          <Play className="size-3.5" />
          Resume in New Tab
        </ContextMenuItem>
        <ContextMenuItem onSelect={onCopyResume}>
          <Copy className="size-3.5" />
          Copy Resume Command
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={onOpenLog}>
          <FileJson className="size-3.5" />
          Open Log
        </ContextMenuItem>
        <ContextMenuItem onSelect={onRevealLog}>
          <FolderOpen className="size-3.5" />
          Reveal Log
        </ContextMenuItem>
        {onOpenCwd ? (
          <ContextMenuItem onSelect={onOpenCwd}>
            <FolderOpen className="size-3.5" />
            Open Working Directory
          </ContextMenuItem>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={onCopyId}>Copy Session ID</ContextMenuItem>
        <ContextMenuItem onSelect={onCopyPath}>Copy Log Path</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

function SessionActionsMenu({
  session,
  onResume,
  onCopyResume,
  onCopyId,
  onCopyPath,
  onOpenLog,
  onRevealLog,
  onOpenCwd,
  resumeDisabled
}: {
  session: AiVaultSession
  onResume: () => void
  onCopyResume: () => void
  onCopyId: () => void
  onCopyPath: () => void
  onOpenLog: () => void
  onRevealLog: () => void
  onOpenCwd?: () => void
  resumeDisabled: boolean
}): React.JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`${agentLabel(session.agent)} session actions`}
          onClick={(event) => event.stopPropagation()}
        >
          <MoreHorizontal className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem disabled={resumeDisabled} onSelect={onResume}>
          <Play className="size-3.5" />
          Resume in New Tab
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onCopyResume}>
          <Copy className="size-3.5" />
          Copy Resume Command
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onOpenLog}>
          <FileJson className="size-3.5" />
          Open Log
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onRevealLog}>
          <FolderOpen className="size-3.5" />
          Reveal Log
        </DropdownMenuItem>
        {onOpenCwd ? (
          <DropdownMenuItem onSelect={onOpenCwd}>
            <FolderOpen className="size-3.5" />
            Open Working Directory
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onCopyId}>Copy Session ID</DropdownMenuItem>
        <DropdownMenuItem onSelect={onCopyPath}>Copy Log Path</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function relativeTime(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) {
    return 'Unknown time'
  }
  const diffMs = Date.now() - timestamp
  if (diffMs < 60_000) {
    return 'Just now'
  }
  const minutes = Math.floor(diffMs / 60_000)
  if (minutes < 60) {
    return `${minutes}m ago`
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return `${hours}h ago`
  }
  const days = Math.floor(hours / 24)
  if (days < 30) {
    return `${days}d ago`
  }
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function formatTokenCount(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}m`
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1)}k`
  }
  return String(value)
}
