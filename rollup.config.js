import typescript from 'rollup-plugin-typescript';
import babel from 'rollup-plugin-babel';
import babelrc from 'babelrc-rollup';
import { uglify } from 'rollup-plugin-uglify';

const plugins = [
    typescript({
        typescript: require('typescript'),
        tsconfig: true
    }),
    babel(babelrc())
];

// uncomment for production builds
// plugins.push(uglify());

export default {
    input: 'src/code/index.ts',
    output: {
      file: 'src/plugin/www/bugsee.js',
      format: 'cjs'
    },
    plugins
};