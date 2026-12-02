export default {
  description: 'Example middleware: contributes a quiet status item and panel without touching prompts.',
  ui() {
    return {
      statusItems: [
        { id: 'example-signal', text: 'example', title: 'Example middleware loaded; safe to remove', color: 'rgba(255,255,255,0.52)' },
      ],
      panels: [
        { id: 'example-panel', title: 'Example middleware', lines: ['This panel proves middleware UI contributions are live.', 'Remove ~/.config/devinpp/middleware/session-signal.js to disable it.'] },
      ],
    };
  },
  onEvent(event, context) {
    if (event?.type === 'agent_stopped') context.log('observed completed turn');
  },
};
