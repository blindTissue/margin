import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { MarginRail, computeRailLayout } from '../../components/MarginRail';
import { createDemoConversationTree } from '../mockEngine';

describe('margin-chat Mock Mode End-to-End UI Flow', () => {
  beforeEach(() => {
    window.localStorage.clear();
    // Mock fetch for initial /api/v1/models check when starting in Live mode
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('Offline in unit test')),
    );
  });

  it('switches to Mock mode, loads Demo Thread, opens Tree Inspector, merges <150 tok branch, and promotes/switches branches', async () => {
    render(<App />);

    // Toggle Mock mode
    fireEvent.click(screen.getByRole('button', { name: /Mock/i }));

    // Click Load Demo Thread in header
    const demoButtons = screen.getAllByRole('button', { name: /Load Demo Thread/i });
    fireEvent.click(demoButtons[0]);

    // Verify demo R_1 and pre-seeded margin comment card appear with cache hit rate
    expect(await screen.findByRole('heading', { level: 3 })).toBeInTheDocument();
    const marginRail = screen.getByLabelText('Margin comments');
    expect(
      within(marginRail).getByText(/What happens in browsers without CSS\.highlights support\?/i),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/% cached/i).length).toBeGreaterThanOrEqual(2);

    // Open Tree Inspector and verify buildPrompt JSON is visible
    fireEvent.click(screen.getByRole('button', { name: /Tree Inspector/i }));
    expect(screen.getByText(/Prefix Tree & Prompt Inspector/i)).toBeInTheDocument();
    expect(screen.getByText(/reasoningContent excluded/i)).toBeInTheDocument();

    // Test Resolve -> Reopen cycle on the margin card
    fireEvent.click(within(marginRail).getByRole('button', { name: /^Resolve$/i }));
    expect(within(marginRail).getByText(/^Resolved$/i)).toBeInTheDocument();

    // Reopen by clicking the collapsed card
    fireEvent.click(within(marginRail).getByText(/^Resolved$/i));
    fireEvent.click(await within(marginRail).findByRole('button', { name: /^Reopen$/i }));

    // Test Merge to Main (<150 tokens skip -> inline preview -> Commit Merge)
    fireEvent.click(within(marginRail).getByRole('button', { name: /Merge to Main/i }));
    expect(await within(marginRail).findByText(/Condense skipped \(<150 tokens/i)).toBeInTheDocument();
    fireEvent.click(within(marginRail).getByRole('button', { name: /Commit Merge/i }));

    // Verify inline merged takeaway card appears in the main document
    expect(await screen.findByText(/Merged Side-Note Takeaway/i)).toBeInTheDocument();

    // Re-expand merged card and test Promote to Main -> Branch Switcher pill appears on R_1!
    fireEvent.click(within(marginRail).getByText(/^Merged$/i));
    fireEvent.click(await within(marginRail).findByRole('button', { name: /Promote to Main/i }));

    await waitFor(() => {
      expect(screen.getByText(/Branch 1 \/ 2/i)).toBeInTheDocument();
    });

    // Switch back to Branch 2 (the demoted main continuation with the merge takeaway) via Branch Switcher
    fireEvent.click(screen.getByText(/Branch 1 \/ 2/i));
    fireEvent.click(screen.getByRole('menuitem', { name: /Branch 2/i }));
    await waitFor(() => {
      expect(screen.getByText(/Branch 2 \/ 2/i)).toBeInTheDocument();
      expect(screen.getByText(/Merged Side-Note Takeaway/i)).toBeInTheDocument();
    });

    // Verify separate reasoning & answer tok/s badges are rendered
    expect(screen.getAllByText(/Think \d+\.\d+ tok\/s/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Answer \d+\.\d+ tok\/s/i).length).toBeGreaterThanOrEqual(1);

    // Quick-switch back to Branch 1 using the previous branch stepper arrow
    fireEvent.click(screen.getByRole('button', { name: /Previous branch/i }));
    await waitFor(() => {
      expect(screen.getByText(/Branch 1 \/ 2/i)).toBeInTheDocument();
    });
  });

  it('positions margin draft and side-branch cards directly beside their highlighted span vertical offset', () => {
    const demoTree = createDemoConversationTree();
    const branch = Object.values(demoTree.sideBranches)[0];
    const draftAnchor = {
      quote: 'Append-Only Merge',
      prefix: '3. ',
      suffix: ' & O(1) Promote',
      textStart: 420,
      textEnd: 437,
    };

    const { container } = render(
      <MarginRail
        tree={demoTree}
        visibleBranches={[branch]}
        anchorTops={{
          [branch.anchorNodeId]: 60,
          [branch.id]: 340,
          draft_1: 720,
        }}
        draftComments={[
          {
            id: 'draft_1',
            anchorNodeId: branch.anchorNodeId,
            anchor: draftAnchor,
            initialTop: 720,
          },
        ]}
        focusedBranchId={null}
        hoveredBranchId={null}
        mainReasoningEffort="high"
        isBranchStreaming={() => false}
        onSubmitDraft={vi.fn()}
        onCancelDraft={vi.fn()}
        onFocusBranch={vi.fn()}
        onHoverBranch={vi.fn()}
        onSendFollowUp={vi.fn()}
        onStopStream={vi.fn()}
        onToggleResolve={vi.fn()}
        onPrepareMerge={vi.fn()}
        onCommitMerge={vi.fn()}
        onPromote={vi.fn()}
      />,
    );

    const rail = container.querySelector('.margin-rail')!;
    const slots = Array.from(rail.children) as HTMLElement[];
    expect(slots).toHaveLength(2);
    // Branch card sits at exact highlighted span offset (340px), NOT message top (60px) or 0px!
    expect(slots[0].style.top).toBe('340px');
    // Draft card sits directly at its highlighted span offset (720px) without drifting!
    expect(slots[1].style.top).toBe('720px');
  });

  it('keeps focused overlapping card aligned with its highlight without clipping above y=0', () => {
    const layout = computeRailLayout(
      [
        { key: 'a', desiredTop: 300, height: 220 },
        { key: 'b', desiredTop: 400, height: 200 },
        { key: 'c', desiredTop: 480, height: 180 },
      ],
      'b',
      12,
    );

    // Focused card 'b' stays right at its exact highlight top (400px)
    expect(layout.tops.b).toBe(400);
    // Earlier card 'a' shifts upward cleanly without overlapping 'b' or going negative
    expect(layout.tops.a).toBe(400 - 220 - 12);
    expect(layout.tops.a).toBeGreaterThanOrEqual(0);
    // Later card 'c' sits directly below 'b' with 12px gap
    expect(layout.tops.c).toBe(400 + 200 + 12);
    expect(layout.totalHeight).toBe(layout.tops.c + 180);
  });

  it('supports multiple concurrent unsubmitted draft comment boxes with independent state and image upload', async () => {
    const demoTree = createDemoConversationTree();
    const branch = Object.values(demoTree.sideBranches)[0];
    const onSubmitDraft = vi.fn().mockResolvedValue(undefined);
    const onCancelDraft = vi.fn();

    const drafts = [
      {
        id: 'draft_1',
        anchorNodeId: branch.anchorNodeId,
        anchor: {
          quote: 'Immutable Finalized Nodes',
          prefix: '1. ',
          suffix: ' (R_k)',
          textStart: 120,
          textEnd: 145,
        },
        initialTop: 260,
        createdAt: 1,
      },
      {
        id: 'draft_2',
        anchorNodeId: branch.anchorNodeId,
        anchor: {
          quote: 'Direct Branching from R_k',
          prefix: '2. ',
          suffix: ': Highlighting',
          textStart: 300,
          textEnd: 325,
        },
        initialTop: 620,
        createdAt: 2,
      },
    ];

    render(
      <MarginRail
        tree={demoTree}
        visibleBranches={[]}
        anchorTops={{ draft_1: 260, draft_2: 620 }}
        draftComments={drafts}
        focusedBranchId="draft_2"
        hoveredBranchId={null}
        mainReasoningEffort="high"
        isBranchStreaming={() => false}
        onSubmitDraft={onSubmitDraft}
        onCancelDraft={onCancelDraft}
        onFocusBranch={vi.fn()}
        onHoverBranch={vi.fn()}
        onSendFollowUp={vi.fn()}
        onStopStream={vi.fn()}
        onToggleResolve={vi.fn()}
        onPrepareMerge={vi.fn()}
        onCommitMerge={vi.fn()}
        onPromote={vi.fn()}
      />,
    );

    const rail = screen.getByLabelText('Margin comments');
    const textareas = within(rail).getAllByPlaceholderText(/Ask a side question/i);
    expect(textareas).toHaveLength(2);

    // Type separate questions in each open draft box
    fireEvent.change(textareas[0], { target: { value: 'Question for draft one' } });
    fireEvent.change(textareas[1], { target: { value: 'Question for draft two' } });

    expect((textareas[0] as HTMLTextAreaElement).value).toBe('Question for draft one');
    expect((textareas[1] as HTMLTextAreaElement).value).toBe('Question for draft two');

    // Attach an image to draft one via its file input
    const fileInputs = rail.querySelectorAll('input[type="file"]');
    expect(fileInputs).toHaveLength(2);
    const pngFile = new File(['fake-png'], 'diagram.png', { type: 'image/png' });
    fireEvent.change(fileInputs[0], { target: { files: [pngFile] } });

    await waitFor(() => {
      expect(within(rail).getByAltText('diagram.png')).toBeInTheDocument();
    });

    // Submitting draft 1 calls onSubmitDraft with draft_1 ID and attached image, without affecting draft 2
    const submitButtons = within(rail).getAllByRole('button', { name: /^Comment$/i });
    fireEvent.click(submitButtons[0]);

    await waitFor(() => {
      expect(onSubmitDraft).toHaveBeenCalledTimes(1);
    });
    expect(onSubmitDraft.mock.calls[0][0]).toBe('draft_1');
    expect(onSubmitDraft.mock.calls[0][3]).toBe('Question for draft one');
    expect(onSubmitDraft.mock.calls[0][5]).toHaveLength(1);
    expect(onSubmitDraft.mock.calls[0][5][0].name).toBe('diagram.png');

    // Cancelling draft 2 calls onCancelDraft with only draft_2
    const cancelButtons = within(rail).getAllByRole('button', { name: /^Cancel$/i });
    fireEvent.click(cancelButtons[1]);
    expect(onCancelDraft).toHaveBeenCalledWith('draft_2');
  });

  it('opens multiple simultaneous draft boxes from distinct text selections in App without replacing earlier drafts', async () => {
    render(<App />);

    // Load demo thread in Mock mode
    fireEvent.click(screen.getByRole('button', { name: /Mock/i }));
    fireEvent.click(screen.getAllByRole('button', { name: /Load Demo Thread/i })[0]);

    const markdownBody = await waitFor(() => {
      const el = document.querySelector('.doc-turn--assistant .markdown-body') as HTMLElement | null;
      expect(el).not.toBeNull();
      return el!;
    });

    const selectPhrase = (phrase: string, top: number) => {
      const walker = document.createTreeWalker(markdownBody, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        const text = node.nodeValue ?? '';
        const idx = text.indexOf(phrase);
        if (idx >= 0) {
          const range = document.createRange();
          range.setStart(node, idx);
          range.setEnd(node, idx + phrase.length);
          const mockRect = {
            left: 100,
            top,
            right: 240,
            bottom: top + 20,
            width: 140,
            height: 20,
            x: 100,
            y: top,
            toJSON: () => ({}),
          } as DOMRect;
          range.getBoundingClientRect = () => mockRect;
          range.getClientRects = () => [mockRect] as unknown as DOMRectList;

          vi.spyOn(window, 'getSelection').mockReturnValue({
            rangeCount: 1,
            isCollapsed: false,
            getRangeAt: () => range,
            removeAllRanges: vi.fn(),
          } as unknown as Selection);

          fireEvent.mouseUp(markdownBody);
          return;
        }
        node = walker.nextNode();
      }
      throw new Error(`Phrase "${phrase}" not found in markdown body`);
    };

    // Highlight first passage and open Draft 1
    selectPhrase('Immutable Finalized Nodes', 280);
    const popoverBtn1 = document.querySelector('.selection-popover-btn') as HTMLButtonElement;
    expect(popoverBtn1).not.toBeNull();
    fireEvent.mouseDown(popoverBtn1);

    const marginRail = screen.getByLabelText('Margin comments');
    expect(within(marginRail).getAllByPlaceholderText(/Ask a side question/i)).toHaveLength(1);

    // Highlight a second passage without submitting Draft 1 -> Draft 2 opens alongside Draft 1!
    selectPhrase('Append-Only Merge', 560);
    const popoverBtn2 = document.querySelector('.selection-popover-btn') as HTMLButtonElement;
    expect(popoverBtn2).not.toBeNull();
    fireEvent.mouseDown(popoverBtn2);

    const draftBoxes = within(marginRail).getAllByPlaceholderText(/Ask a side question/i);
    expect(draftBoxes).toHaveLength(2);
    expect(within(marginRail).getByText(/Immutable Finalized Nodes/)).toBeInTheDocument();
    expect(within(marginRail).getByText(/Append-Only Merge/)).toBeInTheDocument();

    vi.restoreAllMocks();
  });

  it('allows collapsing an open side-branch card without resolving it', () => {
    const demoTree = createDemoConversationTree();
    const branch = Object.values(demoTree.sideBranches)[0];
    const onToggleResolve = vi.fn();

    render(
      <MarginRail
        tree={demoTree}
        visibleBranches={[branch]}
        anchorTops={{ [branch.id]: 120 }}
        draftComments={[]}
        focusedBranchId={null}
        hoveredBranchId={null}
        mainReasoningEffort="high"
        isBranchStreaming={() => false}
        onSubmitDraft={vi.fn()}
        onCancelDraft={vi.fn()}
        onFocusBranch={vi.fn()}
        onHoverBranch={vi.fn()}
        onSendFollowUp={vi.fn()}
        onStopStream={vi.fn()}
        onToggleResolve={onToggleResolve}
        onPrepareMerge={vi.fn()}
        onCommitMerge={vi.fn()}
        onPromote={vi.fn()}
      />,
    );

    const rail = screen.getByLabelText('Margin comments');
    expect(within(rail).getByText(/What happens in browsers/i)).toBeInTheDocument();

    // Collapse the open side card via the collapse button (NOT Resolve)
    fireEvent.click(within(rail).getByRole('button', { name: /Collapse card/i }));
    expect(onToggleResolve).not.toHaveBeenCalled();
    expect(within(rail).queryByText(/What happens in browsers/i)).not.toBeInTheDocument();
    expect(within(rail).getByText(/^Open$/i)).toBeInTheDocument();

    // Clicking the collapsed card expands it again
    fireEvent.click(within(rail).getByText(/^Open$/i));
    expect(within(rail).getByText(/What happens in browsers/i)).toBeInTheDocument();
  });

  it('queues a draft comment written while the parent reply is streaming and auto-submits once finalized', async () => {
    const demoTree = createDemoConversationTree();
    const branch = Object.values(demoTree.sideBranches)[0];
    const anchorNode = demoTree.nodes[branch.anchorNodeId];
    const streamingTree = {
      ...demoTree,
      nodes: {
        ...demoTree.nodes,
        [anchorNode.id]: { ...anchorNode, status: 'streaming' as const },
      },
    };
    const onSubmitDraft = vi.fn().mockResolvedValue(undefined);
    const draft = {
      id: 'draft_stream',
      anchorNodeId: anchorNode.id,
      anchor: {
        quote: 'Immutable Finalized Nodes',
        prefix: '1. ',
        suffix: ' (R_k)',
        textStart: 120,
        textEnd: 145,
      },
      initialTop: 220,
      createdAt: 1,
    };

    const { rerender } = render(
      <MarginRail
        tree={streamingTree}
        visibleBranches={[]}
        anchorTops={{ draft_stream: 220 }}
        draftComments={[draft]}
        focusedBranchId="draft_stream"
        hoveredBranchId={null}
        mainReasoningEffort="high"
        isBranchStreaming={() => false}
        onSubmitDraft={onSubmitDraft}
        onCancelDraft={vi.fn()}
        onFocusBranch={vi.fn()}
        onHoverBranch={vi.fn()}
        onSendFollowUp={vi.fn()}
        onStopStream={vi.fn()}
        onToggleResolve={vi.fn()}
        onPrepareMerge={vi.fn()}
        onCommitMerge={vi.fn()}
        onPromote={vi.fn()}
      />,
    );

    const rail = screen.getByLabelText('Margin comments');
    expect(within(rail).getByText(/Reply still streaming/i)).toBeInTheDocument();
    const textarea = within(rail).getByPlaceholderText(/Ask a side question/i);
    fireEvent.change(textarea, { target: { value: 'Follow-up written mid-stream' } });

    // Submit while streaming -> queues instead of calling onSubmitDraft prematurely
    fireEvent.click(within(rail).getByRole('button', { name: /^Queue$/i }));
    expect(onSubmitDraft).not.toHaveBeenCalled();
    expect(within(rail).getByText(/^Queued$/i)).toBeInTheDocument();

    // Once the parent assistant node finishes streaming, the queued draft dispatches automatically
    rerender(
      <MarginRail
        tree={demoTree}
        visibleBranches={[]}
        anchorTops={{ draft_stream: 220 }}
        draftComments={[draft]}
        focusedBranchId="draft_stream"
        hoveredBranchId={null}
        mainReasoningEffort="high"
        isBranchStreaming={() => false}
        onSubmitDraft={onSubmitDraft}
        onCancelDraft={vi.fn()}
        onFocusBranch={vi.fn()}
        onHoverBranch={vi.fn()}
        onSendFollowUp={vi.fn()}
        onStopStream={vi.fn()}
        onToggleResolve={vi.fn()}
        onPrepareMerge={vi.fn()}
        onCommitMerge={vi.fn()}
        onPromote={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(onSubmitDraft).toHaveBeenCalledTimes(1);
    });
    expect(onSubmitDraft.mock.calls[0][0]).toBe('draft_stream');
    expect(onSubmitDraft.mock.calls[0][3]).toBe('Follow-up written mid-stream');
  });
});
