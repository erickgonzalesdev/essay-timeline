import type { FC } from 'react';
import { Composition } from 'remotion';
import projectJson from '../../data/project.json';
import { buildTimeline } from '../shared/timeline';
import type { Project } from '../shared/types';
import { EssayVideo, type EssayVideoProps } from './EssayVideo';

// data/project.json is the source of truth. Remotion Studio watches it and
// re-bundles when the editor or CLI updates segment text or audio duration.
const initialProject = projectJson as Project;

export const RemotionRoot: FC = () => {
  return (
    <Composition
      id="EssayVideo"
      component={EssayVideo}
      width={1920}
      height={1080}
      fps={initialProject.fps}
      durationInFrames={1}
      defaultProps={{ project: initialProject } satisfies EssayVideoProps}
      calculateMetadata={({ props }) => {
        const timeline = buildTimeline(props.project);
        return {
          durationInFrames: timeline.totalFrames,
          fps: props.project.fps,
        };
      }}
    />
  );
};
