export function isRunning(api) {
  try {
    api.getDefaultFormatCodeSettings()
    return true
  } catch {
    return false
  }
}

export function shareSnapshots(api) {
  const snapshots = new Map()
  return {
    getDefaultFormatCodeSettings: () => api.getDefaultFormatCodeSettings(),
    createSnapshot({ openProjects }) {
      const [config] = openProjects
      const snapshot = snapshots.get(config) ?? api.createSnapshot({ openProjects })
      snapshots.set(config, snapshot)
      return {
        getConfiguredProject: (name) => snapshot.getConfiguredProject(name),
        dispose() {},
      }
    },
  }
}
