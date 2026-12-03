import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: ''
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || '页面渲染出现意外错误'
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ReadBook UI Error]', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6">
          <div className="surface-card rounded-2xl p-6 sm:p-8 max-w-md w-full space-y-4 text-center">
            <div className="w-12 h-12 rounded-2xl mx-auto flex items-center justify-center bg-amber-500/15 text-[color:var(--tone-warn)]">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg font-bold m-0">页面遇到了一点小问题</h2>
              <p className="text-xs text-secondary m-0 break-words">{this.state.message}</p>
            </div>
            <div className="flex items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, message: '' });
                  window.location.href = '/';
                }}
                className="btn-secondary text-xs"
              >
                返回书架
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="btn-primary text-xs"
              >
                <RotateCw className="w-3.5 h-3.5" />
                <span>刷新页面</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
