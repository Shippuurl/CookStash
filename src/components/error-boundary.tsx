import { Component, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

interface ErrorBoundaryProps {
  children: ReactNode
  resetKey?: string
  onBackOverview?: () => void
}

interface ErrorBoundaryState {
  hasError: boolean
  errorMessage: string
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, errorMessage: '' }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, errorMessage: error?.message || 'Unexpected render error' }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[CookStash ErrorBoundary]', error, info.componentStack)
  }

  render() {
    if (!this.state.hasError) return this.props.children

    return (
      <div className="flex min-h-[320px] items-center justify-center p-6">
        <Card className="w-full max-w-md border-destructive/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base text-destructive">
              <AlertTriangle className="size-4" />
              页面渲染出现异常 / View Render Error
            </CardTitle>
            <CardDescription className="font-mono text-xs break-all">
              {this.state.errorMessage}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() => this.setState({ hasError: false, errorMessage: '' })}
            >
              <RotateCcw className="size-3.5" />
              重试 / Retry
            </Button>
            {this.props.onBackOverview && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  this.setState({ hasError: false, errorMessage: '' })
                  this.props.onBackOverview?.()
                }}
              >
                返回总览 / Overview
              </Button>
            )}
          </CardContent>
        </Card>
      </div>
    )
  }
}
