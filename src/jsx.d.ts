declare namespace JSX {
  interface Element {}
  interface IntrinsicElements {
    text: {
      fg?: unknown
      children?: unknown
    }
    box: {
      border?: boolean
      flexDirection?: "row" | "column"
      justifyContent?: "flex-start" | "center" | "flex-end" | "space-between" | "space-around" | "space-evenly"
      alignItems?: "flex-start" | "center" | "flex-end" | "stretch"
      gap?: number
      padding?: number
      paddingTop?: number
      paddingRight?: number
      paddingBottom?: number
      paddingLeft?: number
      width?: number | string
      height?: number | string
      style?: unknown
      onMouseUp?: () => void
      children?: unknown
    }
    scrollbox: {
      height?: number | string
      width?: number | string
      scrollY?: boolean
      scrollbarOptions?: unknown
      ref?: (element: { scrollTo: (position: number) => void }) => void
      children?: unknown
    }
    textarea: {
      height?: number | string
      width?: number | string
      placeholder?: string
      initialValue?: string
      focused?: boolean
      onContentChange?: (value: string) => void
      onCursorChange?: (value: { line: number; visualColumn: number }) => void
      ref?: (element: {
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
        lineInfo?: { lineSources?: number[]; lineStartCols?: number[] }
      }) => void
    }
  }
}
