import { describe, expect, it } from 'vitest'
import {
  isEditableKeyboardTarget,
  isInteractiveElement,
  pickNextStageShard,
  type StageShardCandidate,
} from './stageKeyboard'

const STAGE_SHARDS: StageShardCandidate[] = [
  { id: 'center', x: 640, y: 360, isFocal: true },
  { id: 'top-left', x: 320, y: 180, isFocal: false },
  { id: 'top-right', x: 960, y: 190, isFocal: false },
  { id: 'bottom-left', x: 310, y: 530, isFocal: false },
  { id: 'bottom-right', x: 970, y: 540, isFocal: false },
  { id: 'bottom', x: 640, y: 610, isFocal: false },
]

describe('stageKeyboard（第二幕/第三幕键盘导航助手）', () => {
  it('从中心碎片按左右上下可命中对应象限碎片，并能按反方向回到中心', () => {
    const leftId = pickNextStageShard(STAGE_SHARDS, 'center', 'left')
    expect(leftId === 'top-left' || leftId === 'bottom-left').toBe(true)

    expect(pickNextStageShard(STAGE_SHARDS, 'top-left', 'right')).toBe('center')
    expect(pickNextStageShard(STAGE_SHARDS, 'bottom-left', 'right')).toBe('bottom')

    expect(pickNextStageShard(STAGE_SHARDS, 'center', 'down')).toBe('bottom')
    expect(pickNextStageShard(STAGE_SHARDS, 'bottom', 'up')).toBe('center')
  })

  it('在最边缘碎片继续朝外按方向键不会意外跳去对侧', () => {
    expect(pickNextStageShard(STAGE_SHARDS, 'top-right', 'right')).toBeNull()
    expect(pickNextStageShard(STAGE_SHARDS, 'bottom', 'down')).toBeNull()
  })

  it('next / prev 可沿顺时针顺序完整遍历中心与全部邻域碎片并循环', () => {
    const visited: string[] = []
    let cur: string | null = 'center'
    for (let i = 0; i < STAGE_SHARDS.length; i++) {
      cur = pickNextStageShard(STAGE_SHARDS, cur, 'next')
      expect(cur).not.toBeNull()
      visited.push(cur!)
    }
    expect(new Set(visited).size).toBe(STAGE_SHARDS.length)
    expect(visited[visited.length - 1]).toBe('center')

    const back = pickNextStageShard(STAGE_SHARDS, 'center', 'prev')
    expect(back).toBe(visited[visited.length - 2])
  })

  it('空列表返回 null', () => {
    expect(pickNextStageShard([], null, 'left')).toBeNull()
    expect(pickNextStageShard([], null, 'next')).toBeNull()
  })

  it('准确识别输入控件与可交互元素', () => {
    const input = document.createElement('input')
    const textarea = document.createElement('textarea')
    const btn = document.createElement('button')
    const spanInsideBtn = document.createElement('span')
    btn.appendChild(spanInsideBtn)
    const div = document.createElement('div')

    expect(isEditableKeyboardTarget(input)).toBe(true)
    expect(isEditableKeyboardTarget(textarea)).toBe(true)
    expect(isEditableKeyboardTarget(btn)).toBe(false)
    expect(isEditableKeyboardTarget(div)).toBe(false)

    expect(isInteractiveElement(btn)).toBe(true)
    expect(isInteractiveElement(spanInsideBtn)).toBe(true)
    expect(isInteractiveElement(div)).toBe(false)
  })
})
