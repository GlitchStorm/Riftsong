import { Game } from './game.js';

const canvas = document.getElementById('game');
const game = new Game(canvas);

// Handy for debugging in the console (and for automated smoke tests).
window.game = game;
