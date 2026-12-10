import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    rollupOptions: {
      input: { main: 'index.html', board: 'board.html', recap: 'recap.html', about: 'about/index.html' },
    },
  },
})
