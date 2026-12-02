import { useEffect, useRef, useState } from 'react'
import { copyText } from '@/lib/copy-text'

export function CopyPartNumber({ code }: { code: string }) {
  const [feedback, setFeedback] = useState('')
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return <button type="button" aria-label={'复制料号 ' + code} title="复制料号"
    className="block w-full cursor-copy px-2.5 py-2 text-left font-mono underline decoration-dotted underline-offset-4"
    onClick={async event => {
      event.stopPropagation()
      const copied = await copyText(code)
      setFeedback(copied ? '已复制' : '复制失败')
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setFeedback(''), 2000)
    }}>
    {code}<span role="status" className="pl-1 text-xs">{feedback}</span>
  </button>
}
