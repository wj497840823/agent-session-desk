import { useEffect, useState } from 'react'
import type { SystemStats } from '@shared/types'
import { formatBytes } from '@shared/usage'

const MAX_POINTS = 60
const W = 120
const H = 12

interface Series {
  percent: number
  points: number[]
}

function buildPaths(points: number[]): { line: string; area: string } {
  if (points.length < 2) return { line: '', area: '' }
  const line = points
    .map((value, index) => {
      const x = (index / (MAX_POINTS - 1)) * W
      const y = H - (Math.min(100, Math.max(0, value)) / 100) * H
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
  const area = `${line} L${(((points.length - 1) / (MAX_POINTS - 1)) * W).toFixed(1)},${H} L0,${H} Z`
  return { line, area }
}

function Metric(props: {
  kind: 'cpu' | 'memory'
  label: string
  title: string
  series: Series
  highThreshold: number
}): React.JSX.Element {
  const { line, area } = buildPaths(props.series.points)
  const high = props.series.percent >= props.highThreshold
  return (
    <div className={`sys-metric sys-metric-${props.kind}${high ? ' high' : ''}`} title={props.title}>
      <span className="sys-percent">{props.series.percent.toFixed(0)}%</span>
      <span className="sys-label">{props.label}</span>
      <svg className="sys-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
        {area && <path d={area} className="sys-area" />}
        {line && <path d={line} className="sys-line" />}
      </svg>
    </div>
  )
}

/**
 * 左下角系统资源条：左 CPU、右内存，各自带一条最近 60 个采样点（约 3 分钟）的迷你波动图。
 * 主进程每 3s 推送一次采样（IPC.systemStats）。
 */
export default function SystemSparkline(): React.JSX.Element | null {
  const [latest, setLatest] = useState<SystemStats | null>(null)
  const [cpuPoints, setCpuPoints] = useState<number[]>([])
  const [memPoints, setMemPoints] = useState<number[]>([])

  useEffect(() => {
    const push = (prev: number[], value: number): number[] => {
      const next = prev.length >= MAX_POINTS ? prev.slice(prev.length - MAX_POINTS + 1) : prev.slice()
      next.push(value)
      return next
    }
    return window.api.onSystemStats((stats) => {
      setLatest(stats)
      setCpuPoints((prev) => push(prev, stats.cpuPercent))
      setMemPoints((prev) => push(prev, stats.usedPercent))
    })
  }, [])

  if (!latest) return null

  return (
    <div className="sys-metrics">
      <Metric
        kind="cpu"
        label="CPU"
        title={`CPU 利用率：${latest.cpuPercent.toFixed(0)}%（近 3 秒平均）`}
        series={{ percent: latest.cpuPercent, points: cpuPoints }}
        highThreshold={90}
      />
      <Metric
        kind="memory"
        label="内存"
        title={`系统内存：已用 ${formatBytes(latest.usedBytes)} / 共 ${formatBytes(latest.totalBytes)}`}
        series={{ percent: latest.usedPercent, points: memPoints }}
        highThreshold={85}
      />
    </div>
  )
}