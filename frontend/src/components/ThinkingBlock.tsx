import { useEffect, useRef, useState } from 'react';
import { Brain, ChevronDown, ChevronRight } from 'lucide-react';

interface ThinkingBlockProps {
  reasoningContent?: string;
  isStreaming: boolean;
  hasAnswerContent: boolean;
  compact?: boolean;
}

export function ThinkingBlock({
  reasoningContent,
  isStreaming,
  hasAnswerContent,
  compact = false,
}: ThinkingBlockProps) {
  const [isOpen, setIsOpen] = useState<boolean>(isStreaming);
  const wasStreamingRef = useRef<boolean>(isStreaming);

  useEffect(() => {
    // Auto-expand while thinking streams before answer starts, then auto-collapse once complete
    if (isStreaming && !hasAnswerContent) {
      setIsOpen(true);
    } else if (wasStreamingRef.current && !isStreaming) {
      setIsOpen(false);
    }
    wasStreamingRef.current = isStreaming;
  }, [isStreaming, hasAnswerContent]);

  if (!reasoningContent || !reasoningContent.trim()) {
    return null;
  }

  return (
    <div className={`thinking-block ${compact ? 'thinking-block--compact' : ''}`}>
      <button
        type="button"
        className="thinking-toggle"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
      >
        <span className="thinking-toggle-left">
          <Brain size={13} />
          <span>{isStreaming && !hasAnswerContent ? 'Thinking…' : 'Thinking'}</span>
          {isStreaming && !hasAnswerContent && <span className="pulse-dot" />}
        </span>
        {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {isOpen && (
        <div className="thinking-body">
          <pre className="thinking-pre">{reasoningContent}</pre>
        </div>
      )}
    </div>
  );
}
