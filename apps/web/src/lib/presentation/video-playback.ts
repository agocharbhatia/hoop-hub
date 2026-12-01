import type { QueryAnswerArtifact } from '$lib/contracts/answer-response';

export { videoPlaybackUrl } from '$lib/contracts/video-media-url';

/* Presentation helpers */

/** Keep missing link metadata separate from claims about the underlying footage, including saved answers. */
export function videoPlaylistEmptyMessage(
	coverage?: Extract<QueryAnswerArtifact, { type: 'video_playlist' }>['coverage']
): string {
	if (coverage?.videoAvailability === 'source_unavailable') {
		return 'We could not retrieve video links from NBA. Try again later.';
	}
	if (coverage?.videoAvailability === 'association_failed') {
		return 'NBA returned video links, but we could not match them to these plays. No unverified clips are shown.';
	}
	if (coverage?.videoAvailability === 'response_unmatched') {
		return 'NBA’s video response could not be matched to these plays. No unverified clips are shown.';
	}
	if (coverage?.videoAvailability === 'links_missing') {
		return 'NBA did not return video links for these plays. Try again later.';
	}
	if (coverage && coverage.matchingShotEventCount > 0) return 'Clip links could not be verified for these plays.';
	return 'No matching video clips were found.';
}

/* End presentation helpers */
