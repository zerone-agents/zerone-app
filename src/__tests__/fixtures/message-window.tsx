import { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { StickToBottom, useStickToBottomContext } from 'use-stick-to-bottom';
import { MeasuredWindow } from '../../components/chat/MeasuredWindow';

function SearchNavigation({ target }: { target: number | null }) {
  const { stopScroll } = useStickToBottomContext();
  useLayoutEffect(() => {
    if (target === null) return;
    stopScroll();
    document.getElementById(`row-${target}`)?.scrollIntoView({ block: 'center' });
  }, [target, stopScroll]);
  return null;
}

function Fixture() {
  const [target, setTarget] = useState<number | null>(null);
  const [version, setVersion] = useState(0);
  return <>
    <button onClick={() => setTarget(10)}>Search row 10</button>
    <button onClick={() => setTarget(180)}>Search row 180</button>
    <button onClick={() => setVersion(value => value + 1)}>Update tail</button>
    <StickToBottom initial="instant" resize="instant" style={{ height: 500, width: 600 }}>
      <SearchNavigation target={target} />
      <StickToBottom.Content>
        {Array.from({ length: 200 }, (_, index) => <MeasuredWindow key={index} id={`row-${index}`} cacheKey={`fixture:${index}`}
          pinned={index >= 198 || target === index}>
          {() => <div data-row-content={index} style={{ height: 80 + index % 4 * 30 }}>
            Complete message {index}<input aria-label={`input-${index}`} defaultValue="editable" />
          </div>}
        </MeasuredWindow>)}
        <div id="live-tail">Live tail {version}</div>
      </StickToBottom.Content>
    </StickToBottom>
  </>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
