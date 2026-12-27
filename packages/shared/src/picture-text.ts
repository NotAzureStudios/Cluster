/** One line of text in a picture. The box is in fractions of the picture's size, so it fits any copy of it. */
export type PictureTextLine = {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** How far the picture was turned to read it: 90 for text running up its side, 270 for text running down. */
  turn: 0 | 90 | 270;
  /** Where each word starts along the line, then where the last one ends, from 0 to 1. */
  at: number[];
};
