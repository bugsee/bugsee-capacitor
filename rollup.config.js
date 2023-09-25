import typescript from '@rollup/plugin-typescript';
import babel from '@rollup/plugin-babel';
import terser from "@rollup/plugin-terser";

const plugins = [
    typescript({
        typescript: require('typescript'),
        tsconfig: './tsconfig.json'
    }),
    babel({
        // include: ['node_modules/**'],
        extensions: ['.js', '.jsx', '.es6', '.es', '.mjs', '.ts'],
        babelHelpers: 'bundled'
    }),
    // terser()
];

export default {
    input: 'src/code/index.ts',
    output: {
      file: 'dist/www/bugsee.js',
      format: 'cjs',
      exports: 'default'
    },
    plugins
};