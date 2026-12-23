import type { Context } from "@opencode/plugin/tui/plugin"

type RawKeyEvent = {
  name?: string
  ctrl?: boolean
  meta?: boolean
  shift?: boolean
  super?: boolean
  preventDefault: () => void
  stopPropagation: () => void
}

type RawKeyInput = {
  prependListener: (event: "keypress", listener: (event: RawKeyEvent) => void) => void
  off: (event: "keypress", listener: (event: RawKeyEvent) => void) => void
}

type LineInfo = {
  lineSources?: number[]
  lineStartCols?: number[]
}

type Editor = {
  plainText: string
  height: number
  focus: () => void
  newLine: () => boolean
  moveCursorLeft: (options?: { select?: boolean }) => boolean
  moveCursorRight: (options?: { select?: boolean }) => boolean
  moveCursorUp: (options?: { select?: boolean }) => boolean
  moveCursorDown: (options?: { select?: boolean }) => boolean
  gotoLineHome: (options?: { select?: boolean }) => boolean
  gotoLineEnd: (options?: { select?: boolean }) => boolean
  logicalCursor?: { row: number; col: number }
  virtualLineCount?: number
  lineInfo?: LineInfo
}

export type MultilineEditorOptions = {
  title: string
  description?: string
  placeholder?: string
  value?: string
  rows?: number
}

const enterKeys = new Set(["return", "enter", "kpenter", "linefeed"])
const moveKeys: Record<string, (editor: Editor, select: boolean) => unknown> = {
  left: (editor, select) => editor.moveCursorLeft({ select }),
  right: (editor, select) => editor.moveCursorRight({ select }),
  up: (editor, select) => editor.moveCursorUp({ select }),
  down: (editor, select) => editor.moveCursorDown({ select }),
  home: (editor, select) => editor.gotoLineHome({ select }),
  end: (editor, select) => editor.gotoLineEnd({ select }),
}

export function promptMultiline(context: Context, options: MultilineEditorOptions): Promise<string | undefined> {
  const rows = Math.max(1, Math.floor(options.rows ?? 16))
  const description = options.description
  const placeholder = options.placeholder ?? ""
  const boxHeight = rows + 4 + (description ? 2 : 0)
  const muted = context.theme.text.muted

  return new Promise((resolve) => {
    let editor: Editor | undefined
    let scrollbox: { scrollTo: (position: number) => void } | undefined
    let settled = false
    let detachKeys = () => {}

    const settle = (value: string | undefined, clear: boolean) => {
      if (settled) return
      settled = true
      detachKeys()
      if (clear) context.ui.dialog.clear()
      resolve(value)
    }
    const finish = (value: string | undefined) => settle(value, true)

    const visualLine = () => {
      if (!editor) return 0
      const cursor = editor.logicalCursor
      if (!cursor) return 0
      const sources = editor.lineInfo?.lineSources
      const starts = editor.lineInfo?.lineStartCols
      if (!sources?.length || !starts?.length || sources.length !== starts.length) return cursor.row
      let match = -1
      for (let index = 0; index < sources.length; index += 1) {
        if (sources[index] !== cursor.row) continue
        if ((starts[index] ?? 0) <= cursor.col) match = index
        else if (match >= 0) break
      }
      return match >= 0 ? match : cursor.row
    }

    const syncScroll = () => {
      scrollbox?.scrollTo(Math.max(0, visualLine() - (rows - 1)))
    }

    context.ui.dialog.show(
      () => (
        <box flexDirection="column" gap={1} width="100%" paddingLeft={2} paddingRight={2} paddingBottom={1}>
          <box flexDirection="row" justifyContent="space-between" width="100%">
            <text>{options.title}</text>
            <box onMouseUp={() => finish(undefined)}>
              <text fg={muted}>esc</text>
            </box>
          </box>
          <box border flexDirection="column" gap={1} padding={1} width="100%" height={boxHeight}>
            {description ? <text>{description}</text> : null}
            <scrollbox
              ref={(element) => { scrollbox = element }}
              height={rows}
              width="100%"
              scrollY
              scrollbarOptions={{ showArrows: false }}
            >
              <textarea
                ref={(element) => {
                  editor = element
                  queueMicrotask(() => {
                    if (!settled) {
                      const initialLines = (options.value ?? "").split("\n").length
                      element.height = Math.max(rows, initialLines, element.virtualLineCount ?? 0)
                      syncScroll()
                      element.focus()
                    }
                  })
                }}
                focused
                height={rows}
                width="100%"
                initialValue={options.value}
                placeholder={placeholder}
                onContentChange={() => {
                  if (!editor) return
                  const logicalLines = editor.plainText.split("\n").length
                  const visualLines = editor.virtualLineCount ?? 0
                  editor.height = Math.max(rows, logicalLines, visualLines)
                  syncScroll()
                }}
                onCursorChange={() => syncScroll()}
              />
            </scrollbox>
          </box>
          <box flexDirection="row" justifyContent="flex-end" width="100%">
            <box flexDirection="row" gap={1} onMouseUp={() => finish(editor?.plainText)}>
              <text>Submit</text>
              <text fg={muted}>Ctrl+Enter</text>
            </box>
          </box>
        </box>
      ),
      () => settle(undefined, false),
    )
    context.ui.dialog.set({ size: "large", centered: true })

    const keyInput = (context.renderer as unknown as { keyInput?: RawKeyInput }).keyInput
    const onKeyPress = (event: RawKeyEvent) => {
      if (settled || !event.name) return
      if (event.name === "escape") {
        event.preventDefault()
        event.stopPropagation()
        finish(undefined)
        return
      }
      if (enterKeys.has(event.name)) {
        event.preventDefault()
        event.stopPropagation()
        if (event.ctrl) finish(editor?.plainText)
        else editor?.newLine()
        return
      }
      const move = moveKeys[event.name]
      if (!move || !editor || event.ctrl || event.meta || event.super) return
      event.preventDefault()
      event.stopPropagation()
      move(editor, Boolean(event.shift))
      syncScroll()
    }
    if (keyInput) {
      keyInput.prependListener("keypress", onKeyPress)
      detachKeys = () => keyInput.off("keypress", onKeyPress)
    }
  })
}
